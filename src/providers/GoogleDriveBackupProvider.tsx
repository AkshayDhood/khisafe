import * as Google from 'expo-auth-session/providers/google';
import type { TokenResponse } from 'expo-auth-session';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { getDatabase } from '../core/database/connection/expoClient';
import { GoogleApiClient, GoogleApiError } from '../core/google/googleApiClient';
import {
  GOOGLE_DRIVE_SCOPE,
  GOOGLE_GMAIL_READONLY_SCOPE,
  googleUnifiedScopes,
} from '../core/google/googlePermissions';
import {
  getGoogleOAuthConfig,
  googleOAuthConfigurationError,
} from '../core/google/googleOAuthConfig';
import {
  GoogleReauthorizationRequiredError,
  GoogleTokenManager,
  onUnifiedInvalidGrant,
} from '../core/google/googleTokenManager';
import {
  executeDriveBackup,
  DriveBackupBusyError,
  recoverAbandonedDriveBackup,
} from '../services/drive/driveBackupCoordinator';
import {
  cleanupStaleDriveBackupTempFiles,
  GoogleDriveService,
} from '../services/drive/googleDriveService';
import { parseAndValidateBackup } from '../services/backup/backup';
import {
  clearDriveBackupMetadata,
  DEFAULT_DRIVE_BACKUP_METADATA,
  getDriveBackupMetadata,
  saveDriveBackupMetadata,
  type DriveBackupMetadata,
} from '../services/drive/driveBackupState';
import {
  nextMonthlyBackupDate,
  shouldResumePendingAutomaticBackup,
} from '../services/drive/driveBackupSchedule';
import { syncGoogleBackgroundScheduler } from '../services/drive/driveBackupScheduler';
import {
  isGmailSyncDue,
  synchronizeGmailTransactions,
  type GmailSyncResult,
} from '../services/gmail/gmailSyncCoordinator';
import {
  clearGmailSyncState,
  DEFAULT_GMAIL_SYNC_STATE,
  getGmailSyncState,
  saveGmailSyncState,
  type GmailSyncState,
} from '../services/gmail/gmailSyncState';
import {
  GoogleDriveBackupContext,
  type GoogleDriveBackupController,
} from './GoogleDriveBackupContext';
import { GoogleGmailContext, type GoogleGmailController } from './GoogleGmailContext';
import { createId } from '../shared/utils/ids';

export function GoogleDriveBackupProvider({
  appUnlocked,
  children,
}: {
  appUnlocked: boolean;
  children: ReactNode;
}) {
  const oauthConfig = useMemo(() => getGoogleOAuthConfig(), []);
  const [metadata, setMetadata] = useState<DriveBackupMetadata>(DEFAULT_DRIVE_BACKUP_METADATA);
  const [loading, setLoading] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [operationType, setOperationType] = useState<'backup' | 'restore' | null>(null);
  const [listingBackups, setListingBackups] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [uiError, setUiError] = useState<string | null>(null);
  const [gmailState, setGmailState] = useState<GmailSyncState>(DEFAULT_GMAIL_SYNC_STATE);
  const [gmailLoading, setGmailLoading] = useState(true);
  const [gmailConnecting, setGmailConnecting] = useState(false);
  const [gmailSyncing, setGmailSyncing] = useState(false);
  const [gmailUiError, setGmailUiError] = useState<string | null>(null);
  const [pendingAuth, setPendingAuth] = useState(false);
  const [authPrompt, setAuthPrompt] = useState<(() => Promise<{ type: string }>) | null>(null);
  const promptStarted = useRef(false);
  const operationInProgress = useRef(false);
  const pendingAutoAttempt = useRef<string | null>(null);
  const gmailOperationInProgress = useRef(false);
  const tokenManager = useMemo(
    () => (oauthConfig ? new GoogleTokenManager(oauthConfig) : null),
    [oauthConfig],
  );
  const configurationError = oauthConfig ? null : googleOAuthConfigurationError();

  const refresh = useCallback(async () => {
    try {
      let stored = await getDriveBackupMetadata();
      if (stored.status === 'running') {
        stored = await recoverAbandonedDriveBackup(await getDatabase());
      }
      setMetadata(stored);
      setUiError(null);
      await syncGoogleBackgroundScheduler();
    } catch (cause) {
      setUiError(cause instanceof Error ? cause.message : 'Could not load Google Drive settings.');
    } finally {
      setLoading(false);
    }
  }, []);

  const runAutomaticPendingBackup = useCallback(async () => {
    if (!appUnlocked || !oauthConfig || operationInProgress.current) return;
    let stored: DriveBackupMetadata;
    try {
      stored = await getDriveBackupMetadata();
    } catch (cause) {
      setUiError(cause instanceof Error ? cause.message : 'Could not load Google Drive settings.');
      return;
    }
    if (!shouldResumePendingAutomaticBackup(stored, appUnlocked)) {
      return;
    }
    const attemptKey = `${stored.pendingPeriod}:${stored.status}`;
    if (pendingAutoAttempt.current === attemptKey) return;
    pendingAutoAttempt.current = attemptKey;
    operationInProgress.current = true;
    setBusy(true);
    setOperationType('backup');
    try {
      const db = await getDatabase();
      const updated = await executeDriveBackup(db, oauthConfig, 'automatic');
      setMetadata(updated);
      setUiError(null);
      await syncGoogleBackgroundScheduler();
    } catch (cause) {
      setMetadata(await getDriveBackupMetadata());
      if (!(cause instanceof DriveBackupBusyError)) {
        setUiError(cause instanceof Error ? cause.message : 'Automatic backup needs attention.');
      }
    } finally {
      operationInProgress.current = false;
      setBusy(false);
      setOperationType(null);
    }
  }, [appUnlocked, oauthConfig]);

  const resumePendingAutomaticBackup = useCallback(async () => {
    pendingAutoAttempt.current = null;
    await runAutomaticPendingBackup();
  }, [runAutomaticPendingBackup]);

  const refreshGmail = useCallback(async () => {
    try {
      const stored = await getGmailSyncState();
      setGmailState(stored);
      setGmailUiError(null);
      await syncGoogleBackgroundScheduler();
    } catch (cause) {
      setGmailUiError(cause instanceof Error ? cause.message : 'Could not load Gmail settings.');
    } finally {
      setGmailLoading(false);
    }
  }, []);

  const runGmailSync = useCallback(async (): Promise<GmailSyncResult> => {
    if (!appUnlocked) {
      throw new Error('Unlock Khisafe before synchronizing Gmail.');
    }
    if (!oauthConfig) {
      const message = configurationError ?? 'Google OAuth is not configured for this build.';
      setGmailUiError(message);
      throw new Error(message);
    }
    if (gmailOperationInProgress.current) {
      throw new Error('Gmail synchronization is already running.');
    }
    gmailOperationInProgress.current = true;
    setGmailSyncing(true);
    setGmailUiError(null);
    try {
      const result = await synchronizeGmailTransactions(await getDatabase(), oauthConfig);
      setGmailState(await getGmailSyncState());
      try {
        await syncGoogleBackgroundScheduler();
      } catch (cause) {
        setGmailUiError(
          cause instanceof Error
            ? `Gmail synced, but background synchronization could not be scheduled: ${cause.message}`
            : 'Gmail synced, but background synchronization could not be scheduled.',
        );
      }
      return result;
    } catch (cause) {
      let message = cause instanceof Error ? cause.message : 'Gmail synchronization failed.';
      try {
        setGmailState(await getGmailSyncState());
      } catch (stateCause) {
        message = `${message} Gmail connection state could not be refreshed: ${
          stateCause instanceof Error ? stateCause.message : 'unknown state error'
        }`;
      }
      setGmailUiError(message);
      try {
        await syncGoogleBackgroundScheduler();
      } catch {
        console.warn('[gmail-sync] scheduler_update_failed');
      }
      throw cause;
    } finally {
      gmailOperationInProgress.current = false;
      setGmailSyncing(false);
    }
  }, [appUnlocked, configurationError, oauthConfig]);

  const beginGoogleAuthorization = useCallback(() => {
    if (!oauthConfig) {
      const message = configurationError ?? 'Google OAuth is not configured for this build.';
      setUiError(message);
      setGmailUiError(message);
      return;
    }
    setUiError(null);
    setGmailUiError(null);
    setConnecting(true);
    setGmailConnecting(true);
    promptStarted.current = false;
    setPendingAuth(true);
  }, [configurationError, oauthConfig]);

  const handlePromptReady = useCallback((prompt: (() => Promise<{ type: string }>) | null) => {
    setAuthPrompt((current) => (current === prompt ? current : prompt));
  }, []);

  const finishAuthorization = useCallback(() => {
    promptStarted.current = false;
    setPendingAuth(false);
    setConnecting(false);
    setGmailConnecting(false);
  }, []);

  useEffect(() => {
    cleanupStaleDriveBackupTempFiles();
  }, []);

  useEffect(() => {
    return onUnifiedInvalidGrant(async () => {
      try {
        const [drive, gmail] = await Promise.all([getDriveBackupMetadata(), getGmailSyncState()]);
        setMetadata(drive);
        setGmailState(gmail);
      } catch {
        // State will refresh on next foreground/refresh cycle.
      }
      const message =
        'Google Account authorization is no longer valid. Reconnect Google Account to continue.';
      setUiError(message);
      setGmailUiError(message);
    });
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    void refreshGmail()
      .then(async () => {
        if (!appUnlocked) return;
        const stored = await getGmailSyncState();
        if (oauthConfig && isGmailSyncDue(stored)) {
          await runGmailSync();
        }
      })
      .catch((cause: unknown) => {
        setGmailUiError(cause instanceof Error ? cause.message : 'Gmail synchronization failed.');
      });
  }, [appUnlocked, oauthConfig, refreshGmail, runGmailSync]);

  useEffect(() => {
    if (!appUnlocked) {
      pendingAutoAttempt.current = null;
      return;
    }
    void runAutomaticPendingBackup();
  }, [appUnlocked, metadata.pendingPeriod, metadata.status, runAutomaticPendingBackup]);

  useEffect(() => {
    if (!pendingAuth || !authPrompt) return;
    if (promptStarted.current) return;
    promptStarted.current = true;
    void authPrompt()
      .then((result) => {
        if (result.type === 'cancel' || result.type === 'dismiss') {
          finishAuthorization();
        }
      })
      .catch((cause: unknown) => {
        finishAuthorization();
        const message =
          cause instanceof Error ? cause.message : 'Google sign-in could not be started.';
        setUiError(message);
        setGmailUiError(message);
      });
  }, [authPrompt, finishAuthorization, pendingAuth]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state: AppStateStatus) => {
      if (state !== 'active') return;
      pendingAutoAttempt.current = null;
      void refresh().then(() => runAutomaticPendingBackup());
      void refreshGmail()
        .then(async () => {
          if (!appUnlocked) return;
          const stored = await getGmailSyncState();
          if (oauthConfig && isGmailSyncDue(stored)) await runGmailSync();
        })
        .catch((cause: unknown) => {
          setGmailUiError(cause instanceof Error ? cause.message : 'Gmail synchronization failed.');
        });
    });
    return () => subscription.remove();
  }, [appUnlocked, oauthConfig, refresh, refreshGmail, runAutomaticPendingBackup, runGmailSync]);

  const handleUnifiedAuthTokens = useCallback(
    async (authentication: TokenResponse | null) => {
      if (!authentication?.accessToken || !tokenManager || !oauthConfig) {
        finishAuthorization();
        const message = 'Google did not return an access token. Try connecting again.';
        setUiError(message);
        setGmailUiError(message);
        return;
      }
      try {
        const account = await loadGoogleAccount(authentication.accessToken);
        const [previousDrive, previousGmail] = await Promise.all([
          getDriveBackupMetadata(),
          getGmailSyncState(),
        ]);

        if (previousDrive.account && previousDrive.account.id !== account.id) {
          throw new Error(
            'Disconnect your current Google account in Khisafe before connecting a different account.',
          );
        }
        if (previousGmail.account && previousGmail.account.id !== account.id) {
          throw new Error(
            'Disconnect your current Google account in Khisafe before connecting a different account.',
          );
        }

        const isSameAccount =
          previousDrive.account?.id === account.id || previousGmail.account?.id === account.id;
        const effectiveScopes = await tokenManager.saveUnifiedSignInTokens(
          {
            accessToken: authentication.accessToken,
            refreshToken: authentication.refreshToken,
            expiresIn: authentication.expiresIn,
            scope: authentication.scope,
          },
          isSameAccount,
        );

        // Fail closed: require explicit scope confirmation before marking a service active.
        const hasDriveScope = effectiveScopes.includes(GOOGLE_DRIVE_SCOPE);
        const hasGmailScope = effectiveScopes.includes(GOOGLE_GMAIL_READONLY_SCOPE);

        // Persist BOTH Drive and Gmail metadata immediately after token commit
        // so a subsequent Drive folder lookup failure never leaves Gmail unpersisted.
        const baseDriveMetadata: DriveBackupMetadata =
          previousDrive.account?.id === account.id
            ? {
                ...previousDrive,
                account,
                status: hasDriveScope ? 'idle' : 'reconnect_required',
                lastErrorCategory: hasDriveScope ? null : 'authentication',
              }
            : {
                ...DEFAULT_DRIVE_BACKUP_METADATA,
                account,
                status: hasDriveScope ? 'idle' : 'reconnect_required',
                lastErrorCategory: hasDriveScope ? null : 'authentication',
              };
        const updatedGmail: GmailSyncState = {
          ...(previousGmail.account?.id === account.id ? previousGmail : DEFAULT_GMAIL_SYNC_STATE),
          account,
          connectionId:
            previousGmail.account?.id === account.id && previousGmail.connectionId
              ? previousGmail.connectionId
              : createId(),
          activeSyncId: null,
          status: hasGmailScope ? 'idle' : 'reconnect_required',
          lastErrorCategory: hasGmailScope ? null : 'authentication',
        };

        await Promise.all([
          saveDriveBackupMetadata(baseDriveMetadata),
          saveGmailSyncState(updatedGmail),
        ]);
        setMetadata(baseDriveMetadata);
        setGmailState(updatedGmail);
        setUiError(
          hasDriveScope
            ? null
            : 'Google Drive permission was not granted. Reconnect Google to enable backup and restore.',
        );
        setGmailUiError(
          hasGmailScope
            ? null
            : 'Gmail read-only permission was not granted. Reconnect Google to enable email detection.',
        );

        // Inspect Drive backup folder separately so failures do not affect Gmail state.
        let updatedDrive = baseDriveMetadata;
        if (hasDriveScope) {
          try {
            const drive = new GoogleDriveService(new GoogleApiClient(tokenManager));
            const location = await drive.inspectBackupLocation(
              baseDriveMetadata.folderId,
              baseDriveMetadata.fileId,
            );
            updatedDrive = {
              ...baseDriveMetadata,
              folderId: location.folderId,
              fileId: location.fileId,
            };
            await saveDriveBackupMetadata(updatedDrive);
            setMetadata(updatedDrive);
          } catch (driveCause) {
            setUiError(
              driveCause instanceof Error
                ? `Connected to Google, but Drive backup folder inspection failed: ${driveCause.message}`
                : 'Connected to Google, but Drive backup folder inspection failed.',
            );
          }
        }

        await syncGoogleBackgroundScheduler();
        finishAuthorization();

        if (
          hasDriveScope &&
          updatedDrive.automaticBackupEnabled &&
          updatedDrive.pendingPeriod &&
          appUnlocked
        ) {
          pendingAutoAttempt.current = null;
          void runAutomaticPendingBackup();
        }
        if (hasGmailScope && appUnlocked) {
          void runGmailSync().catch((cause: unknown) => {
            setGmailUiError(
              cause instanceof Error ? cause.message : 'Gmail synchronization failed.',
            );
          });
        }
      } catch (cause) {
        finishAuthorization();
        try {
          setMetadata(await getDriveBackupMetadata());
          setGmailState(await getGmailSyncState());
        } catch {
          // Keep current state if refresh fails.
        }
        const message =
          cause instanceof GoogleApiError
            ? cause.message
            : cause instanceof GoogleReauthorizationRequiredError
              ? cause.message
              : cause instanceof Error
                ? cause.message
                : 'Could not connect Google Account.';
        setUiError(message);
        setGmailUiError(message);
      }
    },
    [
      appUnlocked,
      finishAuthorization,
      oauthConfig,
      runAutomaticPendingBackup,
      runGmailSync,
      tokenManager,
    ],
  );

  const disconnectUnified = useCallback(async () => {
    let revocationError: unknown;
    if (tokenManager) {
      try {
        await tokenManager.revokeAndClearAll();
      } catch (cause) {
        revocationError = cause;
      }
    }
    await Promise.all([clearDriveBackupMetadata(), clearGmailSyncState()]);
    setMetadata({ ...DEFAULT_DRIVE_BACKUP_METADATA });
    setGmailState({ ...DEFAULT_GMAIL_SYNC_STATE });

    let schedulerError: unknown;
    try {
      await syncGoogleBackgroundScheduler();
    } catch (cause) {
      schedulerError = cause;
    }
    const disconnectError = revocationError ?? schedulerError;
    const message = disconnectError instanceof Error ? disconnectError.message : null;
    setUiError(message);
    setGmailUiError(message);
    if (disconnectError) throw disconnectError;
  }, [tokenManager]);

  const connectGmail = useCallback(async () => {
    beginGoogleAuthorization();
  }, [beginGoogleAuthorization]);

  const disconnectGmail = disconnectUnified;

  const connect = useCallback(async () => {
    beginGoogleAuthorization();
  }, [beginGoogleAuthorization]);

  const disconnect = disconnectUnified;

  const runManualBackup = useCallback(async () => {
    if (!oauthConfig) {
      setUiError(configurationError ?? 'Google OAuth is not configured for this build.');
      throw new Error(configurationError ?? 'Google OAuth is not configured for this build.');
    }
    if (operationInProgress.current) throw new DriveBackupBusyError();
    operationInProgress.current = true;
    setBusy(true);
    setOperationType('backup');
    setProgress(0);
    setUiError(null);
    try {
      const db = await getDatabase();
      const updated = await executeDriveBackup(db, oauthConfig, 'manual', setProgress);
      setMetadata(updated);
      await syncGoogleBackgroundScheduler();
    } catch (cause) {
      setMetadata(await getDriveBackupMetadata());
      setUiError(cause instanceof Error ? cause.message : 'Google Drive backup failed.');
      throw cause;
    } finally {
      operationInProgress.current = false;
      setBusy(false);
      setOperationType(null);
      setProgress(null);
    }
  }, [configurationError, oauthConfig]);

  const listBackups = useCallback(async () => {
    if (!appUnlocked) throw new Error('Unlock Khisafe before browsing Drive backups.');
    if (!oauthConfig) {
      const message = configurationError ?? 'Google OAuth is not configured for this build.';
      setUiError(message);
      throw new Error(message);
    }
    const stored = await getDriveBackupMetadata();
    if (!stored.account) throw new Error('Connect a Google account before browsing Drive backups.');

    setListingBackups(true);
    setUiError(null);
    try {
      const service = new GoogleDriveService(
        new GoogleApiClient(new GoogleTokenManager(oauthConfig)),
      );
      const result = await service.listBackups(stored.folderId);
      return result.backups;
    } catch (cause) {
      setUiError(cause instanceof Error ? cause.message : 'Could not list Drive backups.');
      throw cause;
    } finally {
      setListingBackups(false);
    }
  }, [appUnlocked, configurationError, oauthConfig]);

  const downloadBackup = useCallback(
    async (fileId: string) => {
      if (!appUnlocked) throw new Error('Unlock Khisafe before downloading a Drive backup.');
      if (!oauthConfig) {
        const message = configurationError ?? 'Google OAuth is not configured for this build.';
        setUiError(message);
        throw new Error(message);
      }
      if (operationInProgress.current) throw new DriveBackupBusyError();
      const stored = await getDriveBackupMetadata();
      if (!stored.account) {
        throw new Error('Connect a Google account before downloading a Drive backup.');
      }

      operationInProgress.current = true;
      setBusy(true);
      setOperationType('restore');
      setProgress(null);
      setUiError(null);
      try {
        const service = new GoogleDriveService(
          new GoogleApiClient(new GoogleTokenManager(oauthConfig)),
        );
        const downloaded = await service.downloadBackup(fileId, stored.folderId);
        return {
          backup: parseAndValidateBackup(downloaded.content),
          file: downloaded.backup,
        };
      } catch (cause) {
        setUiError(cause instanceof Error ? cause.message : 'Could not download the Drive backup.');
        throw cause;
      } finally {
        operationInProgress.current = false;
        setBusy(false);
        setOperationType(null);
      }
    },
    [appUnlocked, configurationError, oauthConfig],
  );

  const setAutomaticBackupEnabled = useCallback(
    async (enabled: boolean) => {
      const stored = await getDriveBackupMetadata();
      if (enabled && (!oauthConfig || !stored.account)) {
        throw new Error(
          configurationError ?? 'Connect a Google account before enabling automatic backups.',
        );
      }
      const updated: DriveBackupMetadata = {
        ...stored,
        automaticBackupEnabled: enabled,
        nextScheduledAt: enabled
          ? (stored.nextScheduledAt ??
            nextMonthlyBackupDate(new Date(), stored.monthlyBackupDay).toISOString())
          : null,
        pendingPeriod: enabled ? stored.pendingPeriod : null,
        status: enabled ? stored.status : stored.status === 'running' ? 'running' : 'idle',
        lastErrorCategory: enabled ? stored.lastErrorCategory : null,
      };
      await saveDriveBackupMetadata(updated);
      setMetadata(updated);
      setUiError(null);
      try {
        await syncGoogleBackgroundScheduler();
      } catch (cause) {
        const failed: DriveBackupMetadata = {
          ...updated,
          automaticBackupEnabled: false,
          nextScheduledAt: null,
          status: 'failed',
          lastErrorCategory: 'scheduler',
        };
        await saveDriveBackupMetadata(failed);
        setMetadata(failed);
        setUiError(cause instanceof Error ? cause.message : 'Could not schedule monthly backups.');
        throw cause;
      }
    },
    [configurationError, oauthConfig],
  );

  const gmailController = useMemo<GoogleGmailController>(
    () => ({
      configured: Boolean(oauthConfig),
      configurationError,
      state: gmailState,
      loading: gmailLoading,
      connecting: gmailConnecting,
      syncing: gmailSyncing,
      uiError: gmailUiError,
      connect: connectGmail,
      disconnect: disconnectGmail,
      syncNow: runGmailSync,
      refresh: refreshGmail,
    }),
    [
      oauthConfig,
      configurationError,
      gmailState,
      gmailLoading,
      gmailConnecting,
      gmailSyncing,
      gmailUiError,
      connectGmail,
      disconnectGmail,
      runGmailSync,
      refreshGmail,
    ],
  );

  const controller = useMemo<GoogleDriveBackupController>(
    () => ({
      configured: Boolean(oauthConfig),
      configurationError,
      state: metadata,
      loading,
      connecting,
      busy,
      operationType,
      listingBackups,
      progress,
      uiError,
      connect,
      disconnect,
      runManualBackup,
      listBackups,
      downloadBackup,
      resumePendingAutomaticBackup,
      setAutomaticBackupEnabled,
      refresh,
    }),
    [
      oauthConfig,
      configurationError,
      metadata,
      loading,
      connecting,
      busy,
      operationType,
      listingBackups,
      progress,
      uiError,
      connect,
      disconnect,
      runManualBackup,
      listBackups,
      downloadBackup,
      resumePendingAutomaticBackup,
      setAutomaticBackupEnabled,
      refresh,
    ],
  );

  return (
    <GoogleDriveBackupContext.Provider value={controller}>
      <GoogleGmailContext.Provider value={gmailController}>
        {oauthConfig && pendingAuth ? (
          <GoogleAuthFlow
            config={oauthConfig}
            loginHint={(metadata.account ?? gmailState.account)?.email}
            onPromptReady={handlePromptReady}
            onResponse={(authentication) => {
              void handleUnifiedAuthTokens(authentication);
            }}
            onCancelled={finishAuthorization}
            onError={(message) => {
              finishAuthorization();
              setUiError(message);
              setGmailUiError(message);
            }}
          />
        ) : null}
        {children}
      </GoogleGmailContext.Provider>
    </GoogleDriveBackupContext.Provider>
  );
}

function GoogleAuthFlow({
  config,
  loginHint,
  onPromptReady,
  onResponse,
  onCancelled,
  onError,
}: {
  config: NonNullable<ReturnType<typeof getGoogleOAuthConfig>>;
  loginHint?: string;
  onPromptReady: (prompt: (() => Promise<{ type: string }>) | null) => void;
  onResponse: (authentication: TokenResponse | null) => void;
  onCancelled: () => void;
  onError: (message: string) => void;
}) {
  const requestConfig = useMemo(
    () => ({
      androidClientId: config.androidClientId,
      webClientId: config.webClientId ?? undefined,
      scopes: googleUnifiedScopes(),
      ...(loginHint ? { loginHint } : {}),
      extraParams: {
        prompt: loginHint ? 'consent' : 'select_account consent',
        include_granted_scopes: 'true',
      },
    }),
    [config.androidClientId, config.webClientId, loginHint],
  );
  const [request, response, promptAsync] = Google.useAuthRequest(requestConfig);
  const processedResponse = useRef<string | null>(null);
  const promptAsyncRef = useRef(promptAsync);
  useEffect(() => {
    promptAsyncRef.current = promptAsync;
  }, [promptAsync]);
  const stablePrompt = useCallback(() => promptAsyncRef.current(), []);

  useEffect(() => {
    onPromptReady(request ? stablePrompt : null);
    return () => onPromptReady(null);
  }, [onPromptReady, request, stablePrompt]);

  useEffect(() => {
    if (!response) return;
    if (response.type === 'success') {
      const responseKey =
        response.params.state ?? response.authentication?.accessToken ?? 'missing-access-token';
      if (processedResponse.current === responseKey) return;
      processedResponse.current = responseKey;
      onResponse(response.authentication ?? null);
    } else if (response.type === 'cancel' || response.type === 'dismiss') {
      onCancelled();
    } else if (response.type === 'error') {
      onError(response.error?.message ?? 'Google sign-in failed.');
    }
  }, [onCancelled, onError, onResponse, response]);

  return null;
}

async function loadGoogleAccount(accessToken: string): Promise<{ id: string; email: string }> {
  let response: Response;
  try {
    response = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
  } catch {
    throw new Error('Could not reach Google. Check your internet connection and try again.');
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new Error('Google sign-in did not grant account identity access. Reconnect and retry.');
    }
    throw new Error('Google could not verify the connected account. Try again.');
  }
  const identity = (await response.json()) as {
    sub?: string;
    email?: string;
    email_verified?: boolean;
  };
  if (!identity.sub || !identity.email || identity.email_verified === false) {
    throw new Error('Google did not return a verified account email.');
  }
  return { id: identity.sub, email: identity.email };
}
