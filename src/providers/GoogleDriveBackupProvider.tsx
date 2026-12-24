import * as Google from 'expo-auth-session/providers/google';
import type { TokenResponse } from 'expo-auth-session';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { getDatabase } from '../core/database/connection/expoClient';
import { GoogleApiClient, GoogleApiError } from '../core/google/googleApiClient';
import { googleDriveScopes, googleGmailScopes } from '../core/google/googlePermissions';
import {
  getGoogleOAuthConfig,
  googleOAuthConfigurationError,
} from '../core/google/googleOAuthConfig';
import {
  GoogleReauthorizationRequiredError,
  GoogleTokenManager,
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

type GoogleAuthService = 'drive' | 'gmail';
type GoogleAuthPrompt = {
  service: GoogleAuthService;
  prompt: () => Promise<{ type: string }>;
};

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
  const [pendingAuthService, setPendingAuthService] = useState<GoogleAuthService | null>(null);
  const [authPrompt, setAuthPrompt] = useState<GoogleAuthPrompt | null>(null);
  const promptStartedFor = useRef<GoogleAuthService | null>(null);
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

  const beginGoogleAuthorization = useCallback(
    (service: GoogleAuthService) => {
      if (!oauthConfig) {
        const message = configurationError ?? 'Google OAuth is not configured for this build.';
        if (service === 'drive') setUiError(message);
        else setGmailUiError(message);
        return;
      }
      if (service === 'drive') {
        setUiError(null);
        setConnecting(true);
      } else {
        setGmailUiError(null);
        setGmailConnecting(true);
      }
      promptStartedFor.current = null;
      setPendingAuthService(service);
    },
    [configurationError, oauthConfig],
  );

  const handlePromptReady = useCallback(
    (service: GoogleAuthService, prompt: (() => Promise<{ type: string }>) | null) => {
      setAuthPrompt((current) => {
        if (!prompt) return current?.service === service ? null : current;
        if (current?.service === service && current.prompt === prompt) return current;
        return { service, prompt };
      });
    },
    [],
  );

  const finishAuthorization = useCallback((service: GoogleAuthService) => {
    promptStartedFor.current = null;
    setPendingAuthService((current) => (current === service ? null : current));
    if (service === 'drive') setConnecting(false);
    else setGmailConnecting(false);
  }, []);

  useEffect(() => {
    cleanupStaleDriveBackupTempFiles();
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
    if (!pendingAuthService || authPrompt?.service !== pendingAuthService) return;
    if (promptStartedFor.current === pendingAuthService) return;
    const service = pendingAuthService;
    promptStartedFor.current = service;
    void authPrompt
      .prompt()
      .then((result) => {
        if (result.type === 'cancel' || result.type === 'dismiss') {
          finishAuthorization(service);
        }
      })
      .catch((cause: unknown) => {
        finishAuthorization(service);
        const message =
          cause instanceof Error ? cause.message : 'Google sign-in could not be started.';
        if (service === 'drive') setUiError(message);
        else setGmailUiError(message);
      });
  }, [authPrompt, finishAuthorization, pendingAuthService]);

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

  const handleAuthTokens = useCallback(
    async (authentication: TokenResponse | null) => {
      if (!authentication?.accessToken || !tokenManager || !oauthConfig) {
        finishAuthorization('drive');
        setUiError('Google did not return an access token. Try connecting again.');
        return;
      }
      try {
        const account = await loadGoogleAccount(authentication.accessToken);
        const previous = await getDriveBackupMetadata();
        const isSameAccount = previous.account?.id === account.id;
        await tokenManager.saveSignInTokens(
          {
            accessToken: authentication.accessToken,
            refreshToken: authentication.refreshToken,
            expiresIn: authentication.expiresIn,
            scope: authentication.scope,
          },
          isSameAccount,
        );

        const baseMetadata: DriveBackupMetadata = isSameAccount
          ? {
              ...previous,
              account,
              status: 'idle',
              lastErrorCategory: null,
            }
          : {
              ...DEFAULT_DRIVE_BACKUP_METADATA,
              account,
            };
        await saveDriveBackupMetadata(baseMetadata);
        setMetadata(baseMetadata);

        const drive = new GoogleDriveService(new GoogleApiClient(tokenManager));
        const location = await drive.inspectBackupLocation(
          baseMetadata.folderId,
          baseMetadata.fileId,
        );
        const updated = {
          ...baseMetadata,
          folderId: location.folderId,
          fileId: location.fileId,
        };
        await saveDriveBackupMetadata(updated);
        await syncGoogleBackgroundScheduler();
        setMetadata(updated);
        setUiError(null);
        finishAuthorization('drive');
        if (updated.automaticBackupEnabled && updated.pendingPeriod && appUnlocked) {
          pendingAutoAttempt.current = null;
          void runAutomaticPendingBackup();
        }
      } catch (cause) {
        finishAuthorization('drive');
        setMetadata(await getDriveBackupMetadata());
        const message =
          cause instanceof GoogleApiError
            ? cause.message
            : cause instanceof GoogleReauthorizationRequiredError
              ? cause.message
              : cause instanceof Error
                ? cause.message
                : 'Could not connect Google Drive.';
        setUiError(message);
      }
    },
    [appUnlocked, finishAuthorization, oauthConfig, runAutomaticPendingBackup, tokenManager],
  );

  const handleGmailAuthTokens = useCallback(
    async (authentication: TokenResponse | null) => {
      if (!authentication?.accessToken || !oauthConfig) {
        finishAuthorization('gmail');
        setGmailUiError('Google did not return an access token. Try connecting Gmail again.');
        return;
      }

      try {
        const account = await loadGoogleAccount(authentication.accessToken);
        const previous = await getGmailSyncState();
        if (previous.account && previous.account.id !== account.id) {
          throw new Error(
            'Disconnect Gmail in Khisafe before connecting a different Gmail account.',
          );
        }

        const gmailTokenManager = new GoogleTokenManager(oauthConfig, 'gmail');
        await gmailTokenManager.saveSignInTokens(
          {
            accessToken: authentication.accessToken,
            refreshToken: authentication.refreshToken,
            expiresIn: authentication.expiresIn,
            scope: authentication.scope,
          },
          previous.account?.id === account.id,
        );
        const updated: GmailSyncState = {
          ...(previous.account?.id === account.id ? previous : DEFAULT_GMAIL_SYNC_STATE),
          account,
          connectionId: createId(),
          activeSyncId: null,
          status: 'idle',
          lastErrorCategory: null,
        };
        await saveGmailSyncState(updated);
        setGmailState(updated);
        finishAuthorization('gmail');
        if (appUnlocked) {
          void runGmailSync().catch((cause: unknown) => {
            setGmailUiError(
              cause instanceof Error ? cause.message : 'Gmail synchronization failed.',
            );
          });
        } else {
          try {
            await syncGoogleBackgroundScheduler();
          } catch (cause) {
            setGmailUiError(
              cause instanceof Error
                ? `Gmail is connected, but background synchronization could not be scheduled: ${cause.message}`
                : 'Gmail is connected, but background synchronization could not be scheduled.',
            );
          }
        }
      } catch (cause) {
        finishAuthorization('gmail');
        let message = cause instanceof Error ? cause.message : 'Could not connect Google Gmail.';
        try {
          setGmailState(await getGmailSyncState());
        } catch (stateCause) {
          message = `${message} Gmail connection state could not be refreshed: ${
            stateCause instanceof Error ? stateCause.message : 'unknown state error'
          }`;
        }
        setGmailUiError(message);
      }
    },
    [appUnlocked, finishAuthorization, oauthConfig, runGmailSync],
  );

  const connectGmail = useCallback(async () => {
    beginGoogleAuthorization('gmail');
  }, [beginGoogleAuthorization]);

  const disconnectGmail = useCallback(async () => {
    const drive = await getDriveBackupMetadata();
    await clearGmailSyncState();
    setGmailState({ ...DEFAULT_GMAIL_SYNC_STATE });

    let disconnectError: unknown;
    if (oauthConfig) {
      const gmailTokenManager = new GoogleTokenManager(oauthConfig, 'gmail');
      try {
        if (drive.account) await gmailTokenManager.clear();
        else await gmailTokenManager.revokeAndClear();
      } catch (cause) {
        disconnectError = cause;
      }
    }

    try {
      await syncGoogleBackgroundScheduler();
    } catch (cause) {
      disconnectError = disconnectError ?? cause;
    }
    setGmailUiError(disconnectError instanceof Error ? disconnectError.message : null);
    if (disconnectError) throw disconnectError;
  }, [oauthConfig]);

  const connect = useCallback(async () => {
    beginGoogleAuthorization('drive');
  }, [beginGoogleAuthorization]);

  const disconnect = useCallback(async () => {
    let revocationError: unknown;
    if (tokenManager) {
      try {
        const gmail = await getGmailSyncState();
        if (gmail.account) await tokenManager.clear();
        else await tokenManager.revokeAndClear();
      } catch (cause) {
        revocationError = cause;
      }
    }
    await clearDriveBackupMetadata();
    setMetadata({ ...DEFAULT_DRIVE_BACKUP_METADATA });
    let schedulerError: unknown;
    try {
      await syncGoogleBackgroundScheduler();
    } catch (cause) {
      schedulerError = cause;
    }
    const disconnectError = revocationError ?? schedulerError;
    setUiError(disconnectError instanceof Error ? disconnectError.message : null);
    if (disconnectError) throw disconnectError;
  }, [tokenManager]);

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
        {oauthConfig && pendingAuthService ? (
          <GoogleAuthFlow
            config={oauthConfig}
            service={pendingAuthService}
            onPromptReady={handlePromptReady}
            onResponse={(service, authentication) => {
              if (service === 'drive') void handleAuthTokens(authentication);
              else void handleGmailAuthTokens(authentication);
            }}
            onCancelled={finishAuthorization}
            onError={(service, message) => {
              finishAuthorization(service);
              if (service === 'drive') setUiError(message);
              else setGmailUiError(message);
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
  service,
  onPromptReady,
  onResponse,
  onCancelled,
  onError,
}: {
  config: NonNullable<ReturnType<typeof getGoogleOAuthConfig>>;
  service: GoogleAuthService;
  onPromptReady: (
    service: GoogleAuthService,
    prompt: (() => Promise<{ type: string }>) | null,
  ) => void;
  onResponse: (service: GoogleAuthService, authentication: TokenResponse | null) => void;
  onCancelled: (service: GoogleAuthService) => void;
  onError: (service: GoogleAuthService, message: string) => void;
}) {
  const requestConfig = useMemo(
    () => ({
      androidClientId: config.androidClientId,
      webClientId: config.webClientId ?? undefined,
      scopes: service === 'drive' ? googleDriveScopes() : googleGmailScopes(),
      extraParams: {
        access_type: 'offline',
        prompt: 'consent select_account',
        include_granted_scopes: 'true',
      },
    }),
    [config.androidClientId, config.webClientId, service],
  );
  const [request, response, promptAsync] = Google.useAuthRequest(requestConfig);
  const processedResponse = useRef<string | null>(null);
  const promptAsyncRef = useRef(promptAsync);
  useEffect(() => {
    promptAsyncRef.current = promptAsync;
  }, [promptAsync]);
  const stablePrompt = useCallback(() => promptAsyncRef.current(), []);

  useEffect(() => {
    onPromptReady(service, request ? stablePrompt : null);
    return () => onPromptReady(service, null);
  }, [onPromptReady, request, service, stablePrompt]);

  useEffect(() => {
    if (!response) return;
    if (response.type === 'success') {
      const responseKey =
        response.params.state ?? response.authentication?.accessToken ?? 'missing-access-token';
      if (processedResponse.current === responseKey) return;
      processedResponse.current = responseKey;
      onResponse(service, response.authentication ?? null);
    } else if (response.type === 'cancel' || response.type === 'dismiss') {
      onCancelled(service);
    } else if (response.type === 'error') {
      onError(service, response.error?.message ?? 'Google sign-in failed.');
    }
  }, [onCancelled, onError, onResponse, response, service]);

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
