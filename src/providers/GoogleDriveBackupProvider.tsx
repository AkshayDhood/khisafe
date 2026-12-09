import * as Google from 'expo-auth-session/providers/google';
import type { TokenResponse } from 'expo-auth-session';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { getDatabase } from '../core/database/connection/expoClient';
import { GoogleApiClient, GoogleApiError } from '../core/google/googleApiClient';
import { googleDriveScopes } from '../core/google/googlePermissions';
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
import { GoogleDriveService } from '../services/drive/googleDriveService';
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
import { syncDriveBackupScheduler } from '../services/drive/driveBackupScheduler';
import {
  GoogleDriveBackupContext,
  type GoogleDriveBackupController,
} from './GoogleDriveBackupContext';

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
  const [progress, setProgress] = useState<number | null>(null);
  const [uiError, setUiError] = useState<string | null>(null);
  const authPrompt = useRef<(() => Promise<{ type: string }>) | null>(null);
  const operationInProgress = useRef(false);
  const pendingAutoAttempt = useRef<string | null>(null);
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
      if (stored.automaticBackupEnabled) {
        await syncDriveBackupScheduler(true);
      } else {
        await syncDriveBackupScheduler(false);
      }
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
    try {
      const db = await getDatabase();
      const updated = await executeDriveBackup(db, oauthConfig, 'automatic');
      setMetadata(updated);
      setUiError(null);
      await syncDriveBackupScheduler(updated.automaticBackupEnabled);
    } catch (cause) {
      setMetadata(await getDriveBackupMetadata());
      if (!(cause instanceof DriveBackupBusyError)) {
        setUiError(cause instanceof Error ? cause.message : 'Automatic backup needs attention.');
      }
    } finally {
      operationInProgress.current = false;
      setBusy(false);
    }
  }, [appUnlocked, oauthConfig]);

  const resumePendingAutomaticBackup = useCallback(async () => {
    pendingAutoAttempt.current = null;
    await runAutomaticPendingBackup();
  }, [runAutomaticPendingBackup]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!appUnlocked) {
      pendingAutoAttempt.current = null;
      return;
    }
    void runAutomaticPendingBackup();
  }, [appUnlocked, metadata.pendingPeriod, metadata.status, runAutomaticPendingBackup]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state: AppStateStatus) => {
      if (state !== 'active') return;
      pendingAutoAttempt.current = null;
      void refresh().then(() => runAutomaticPendingBackup());
    });
    return () => subscription.remove();
  }, [refresh, runAutomaticPendingBackup]);

  const handleAuthTokens = useCallback(
    async (authentication: TokenResponse | null) => {
      if (!authentication?.accessToken || !tokenManager || !oauthConfig) {
        setConnecting(false);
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
        await syncDriveBackupScheduler(updated.automaticBackupEnabled);
        setMetadata(updated);
        setUiError(null);
        setConnecting(false);
        if (updated.automaticBackupEnabled && updated.pendingPeriod && appUnlocked) {
          pendingAutoAttempt.current = null;
          void runAutomaticPendingBackup();
        }
      } catch (cause) {
        setConnecting(false);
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
    [appUnlocked, oauthConfig, runAutomaticPendingBackup, tokenManager],
  );

  const connect = useCallback(async () => {
    if (!oauthConfig || !authPrompt.current) {
      setUiError(configurationError ?? 'Google sign-in is still loading. Try again in a moment.');
      return;
    }
    setUiError(null);
    setConnecting(true);
    try {
      const result = await authPrompt.current();
      if (result.type !== 'success') setConnecting(false);
    } catch (cause) {
      setConnecting(false);
      setUiError(cause instanceof Error ? cause.message : 'Google sign-in could not be started.');
    }
  }, [configurationError, oauthConfig]);

  const disconnect = useCallback(async () => {
    let schedulerError: unknown;
    try {
      await syncDriveBackupScheduler(false);
    } catch (cause) {
      schedulerError = cause;
    }

    let revocationError: unknown;
    if (tokenManager) {
      try {
        await tokenManager.revokeAndClear();
      } catch (cause) {
        revocationError = cause;
      }
    }
    await clearDriveBackupMetadata();
    setMetadata({ ...DEFAULT_DRIVE_BACKUP_METADATA });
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
    setProgress(0);
    setUiError(null);
    try {
      const db = await getDatabase();
      const updated = await executeDriveBackup(db, oauthConfig, 'manual', setProgress);
      setMetadata(updated);
      await syncDriveBackupScheduler(updated.automaticBackupEnabled);
    } catch (cause) {
      setMetadata(await getDriveBackupMetadata());
      setUiError(cause instanceof Error ? cause.message : 'Google Drive backup failed.');
      throw cause;
    } finally {
      operationInProgress.current = false;
      setBusy(false);
      setProgress(null);
    }
  }, [configurationError, oauthConfig]);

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
        await syncDriveBackupScheduler(enabled);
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

  const controller = useMemo<GoogleDriveBackupController>(
    () => ({
      configured: Boolean(oauthConfig),
      configurationError,
      state: metadata,
      loading,
      connecting,
      busy,
      progress,
      uiError,
      connect,
      disconnect,
      runManualBackup,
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
      progress,
      uiError,
      connect,
      disconnect,
      runManualBackup,
      resumePendingAutomaticBackup,
      setAutomaticBackupEnabled,
      refresh,
    ],
  );

  return (
    <GoogleDriveBackupContext.Provider value={controller}>
      {oauthConfig ? (
        <GoogleAuthFlow
          config={oauthConfig}
          onPromptReady={(prompt) => {
            authPrompt.current = prompt;
          }}
          onResponse={handleAuthTokens}
          onCancelled={() => setConnecting(false)}
          onError={(message) => {
            setConnecting(false);
            setUiError(message);
          }}
        />
      ) : null}
      {children}
    </GoogleDriveBackupContext.Provider>
  );
}

function GoogleAuthFlow({
  config,
  onPromptReady,
  onResponse,
  onCancelled,
  onError,
}: {
  config: NonNullable<ReturnType<typeof getGoogleOAuthConfig>>;
  onPromptReady: (prompt: (() => Promise<{ type: string }>) | null) => void;
  onResponse: (authentication: TokenResponse | null) => void;
  onCancelled: () => void;
  onError: (message: string) => void;
}) {
  const requestConfig = useMemo(
    () => ({
      androidClientId: config.androidClientId,
      webClientId: config.webClientId ?? undefined,
      scopes: googleDriveScopes(),
      extraParams: {
        access_type: 'offline',
        prompt: 'consent select_account',
      },
    }),
    [config.androidClientId, config.webClientId],
  );
  const [request, response, promptAsync] = Google.useAuthRequest(requestConfig);
  const processedResponse = useRef<string | null>(null);

  useEffect(() => {
    onPromptReady(request ? () => promptAsync() : null);
    return () => onPromptReady(null);
  }, [onPromptReady, promptAsync, request]);

  useEffect(() => {
    if (!response) return;
    if (response.type === 'success') {
      if (!response.authentication?.accessToken) return;
      const responseKey = response.params.state ?? response.authentication.accessToken;
      if (processedResponse.current === responseKey) return;
      processedResponse.current = responseKey;
      onResponse(response.authentication);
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
