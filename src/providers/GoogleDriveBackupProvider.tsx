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
  cancelDriveBackgroundBackup,
  cancelScheduledDriveBackgroundBackup,
  enqueueDriveBackgroundBackup,
  getDriveBackupWorkStatus,
  isDriveBackupWorkManagerAvailable,
  subscribeDriveBackupWorkState,
} from '../services/drive/driveBackupWorkManager';
import {
  isGmailSyncDue,
  reconcileGmailSyncState,
  synchronizeGmailTransactions,
  type GmailSyncMode,
} from '../services/gmail/gmailSyncCoordinator';
import {
  clearGmailSyncState,
  DEFAULT_GMAIL_SYNC_INTERVAL_HOURS,
  DEFAULT_GMAIL_SYNC_STATE,
  getEmailDetectionEnabled,
  getGmailSyncIntervalHours,
  getGmailSyncState,
  isGmailSyncActiveStatus,
  setEmailDetectionPreference,
  setGmailSyncIntervalHours as persistGmailSyncIntervalHours,
  updateGmailSyncState,
  type GmailSyncState,
  type GmailSyncSummary,
} from '../services/gmail/gmailSyncState';
import { dismissGmailSyncNotification } from '../services/gmail/gmailSyncNotifications';
import {
  cancelGmailBackgroundSync,
  enqueueGmailBackgroundSync,
  isGmailWorkManagerAvailable,
  subscribeGmailWorkState,
} from '../services/gmail/gmailWorkManager';
import {
  GoogleDriveBackupContext,
  type DriveRestoreStage,
  type GoogleDriveBackupController,
} from './GoogleDriveBackupContext';
import {
  GoogleGmailContext,
  type GmailSyncDispatchResult,
  type GoogleGmailController,
} from './GoogleGmailContext';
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
  const [operationStage, setOperationStage] = useState<DriveRestoreStage | null>(null);
  const [listingBackups, setListingBackups] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [uiError, setUiError] = useState<string | null>(null);
  const [gmailState, setGmailState] = useState<GmailSyncState>(DEFAULT_GMAIL_SYNC_STATE);
  const [gmailLoading, setGmailLoading] = useState(true);
  const [gmailConnecting, setGmailConnecting] = useState(false);
  const [gmailSyncing, setGmailSyncing] = useState(false);
  const [emailDetectionEnabled, setEmailDetectionEnabledState] = useState(true);
  const [gmailSyncIntervalHours, setGmailSyncIntervalHoursState] = useState<number>(
    DEFAULT_GMAIL_SYNC_INTERVAL_HOURS,
  );
  const [gmailUiError, setGmailUiError] = useState<string | null>(null);
  const [pendingAuth, setPendingAuth] = useState(false);
  const [authLoginHint, setAuthLoginHint] = useState<string | undefined>(undefined);
  const [authPrompt, setAuthPrompt] = useState<(() => Promise<{ type: string }>) | null>(null);
  const promptStarted = useRef(false);
  const operationInProgress = useRef(false);
  const pendingAutoAttempt = useRef<string | null>(null);
  const gmailOperationCount = useRef(0);
  const acknowledgedManualIdsRef = useRef<Set<string>>(new Set());
  const [acknowledgedManualIds, setAcknowledgedManualIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const isMountedRef = useRef(true);
  const tempCleanupDoneRef = useRef(false);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);
  const tokenManager = useMemo(
    () => (oauthConfig ? new GoogleTokenManager(oauthConfig) : null),
    [oauthConfig],
  );
  const configurationError = oauthConfig ? null : googleOAuthConfigurationError();

  const refresh = useCallback(async () => {
    try {
      let stored = await getDriveBackupMetadata();
      const workStatus = await getDriveBackupWorkStatus().catch(() => null);
      if (stored.status === 'running' && !workStatus?.running && !operationInProgress.current) {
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
    if (stored.pendingPeriod && stored.retriesExhaustedPeriod === stored.pendingPeriod) {
      return;
    }
    if (stored.retryNextAt) {
      const nextRetryMs = Date.parse(stored.retryNextAt);
      if (Number.isFinite(nextRetryMs) && Date.now() < nextRetryMs) {
        return;
      }
    }
    const attemptKey = `${stored.pendingPeriod}:${stored.status}:${stored.retryCount}`;
    if (pendingAutoAttempt.current === attemptKey) return;
    pendingAutoAttempt.current = attemptKey;

    if (isDriveBackupWorkManagerAvailable()) {
      const workStatus = await getDriveBackupWorkStatus().catch(() => null);
      if (workStatus?.running) return;
      try {
        await enqueueDriveBackgroundBackup('automatic');
        if (isMountedRef.current) setUiError(null);
      } catch (cause) {
        if (isMountedRef.current) {
          setUiError(
            cause instanceof Error ? cause.message : 'Automatic backup could not be scheduled.',
          );
        }
      }
      return;
    }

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
      const db = await getDatabase().catch(() => undefined);
      const [stored, prefEnabled, intervalHours] = await Promise.all([
        reconcileGmailSyncState(db),
        getEmailDetectionEnabled(),
        getGmailSyncIntervalHours(),
      ]);
      if (!isMountedRef.current) return;
      setEmailDetectionEnabledState(prefEnabled);
      setGmailSyncIntervalHoursState(intervalHours);
      const effectiveState: GmailSyncState = {
        ...stored,
        detectionEnabled: prefEnabled,
        syncIntervalHours: intervalHours,
      };
      setGmailState(effectiveState);
      setGmailSyncing(
        gmailOperationCount.current > 0 || isGmailSyncActiveStatus(effectiveState.status),
      );
      if (effectiveState.status === 'completed' || effectiveState.status === 'idle') {
        setGmailUiError(null);
      }
      await syncGoogleBackgroundScheduler();
    } catch (cause) {
      if (isMountedRef.current) {
        setGmailUiError(cause instanceof Error ? cause.message : 'Could not load Gmail settings.');
      }
    } finally {
      if (isMountedRef.current) setGmailLoading(false);
    }
  }, []);

  const setEmailDetectionEnabled = useCallback(async (enabled: boolean) => {
    await setEmailDetectionPreference(enabled);
    setEmailDetectionEnabledState(enabled);
    if (!enabled) {
      await cancelGmailBackgroundSync().catch(() => false);
    }
    const intervalHours = await getGmailSyncIntervalHours();
    const updated = await updateGmailSyncState((current) => {
      if (!current.account) {
        return {
          ...current,
          detectionEnabled: enabled,
          syncIntervalHours: intervalHours,
        };
      }
      return {
        ...current,
        detectionEnabled: enabled,
        syncIntervalHours: intervalHours,
        ...(!enabled && isGmailSyncActiveStatus(current.status)
          ? { status: 'cancelled' as const, activeSyncId: null, workRequestId: null }
          : {}),
      };
    });
    setGmailState(updated);
    setGmailSyncing(isGmailSyncActiveStatus(updated.status));
    setGmailUiError(null);
    await syncGoogleBackgroundScheduler();
  }, []);

  const setGmailSyncIntervalHours = useCallback(async (hours: number) => {
    const normalized = await persistGmailSyncIntervalHours(hours);
    setGmailSyncIntervalHoursState(normalized);
    const prefEnabled = await getEmailDetectionEnabled();
    const updated = await updateGmailSyncState((current) => ({
      ...current,
      detectionEnabled: prefEnabled,
      syncIntervalHours: normalized,
    }));
    setGmailState(updated);
    setGmailUiError(null);
    await syncGoogleBackgroundScheduler();
  }, []);

  const runGmailSync = useCallback(
    async (mode: GmailSyncMode = 'automatic'): Promise<GmailSyncDispatchResult> => {
      if (!appUnlocked) {
        throw new Error('Unlock Khisafe before synchronizing Gmail.');
      }
      if (!oauthConfig) {
        const message = configurationError ?? 'Google OAuth is not configured for this build.';
        if (isMountedRef.current) setGmailUiError(message);
        throw new Error(message);
      }

      const db = await getDatabase();
      // Reconcile persisted state with real WorkManager state first so a stale
      // running/locked flag from a killed process never blocks a new sync.
      const reconciled = await reconcileGmailSyncState(db);
      if (!reconciled.account || !reconciled.connectionId) {
        throw new Error('Connect Gmail before synchronizing transaction emails.');
      }

      // Preferred path on Android: schedule persistent WorkManager job so sync
      // continues reliably when navigating away or removing app from Recent Apps.
      if (isGmailWorkManagerAvailable()) {
        if (isGmailSyncActiveStatus(reconciled.status)) {
          if (isMountedRef.current) {
            setGmailState(reconciled);
            setGmailSyncing(true);
            setGmailUiError(null);
          }
          return { queued: true, state: reconciled };
        }

        const queuedState = await updateGmailSyncState((current) => {
          if (!current.account || isGmailSyncActiveStatus(current.status)) {
            return current;
          }
          return {
            ...current,
            status: 'queued',
            activeSyncId: null,
            lastMode: mode,
            lastErrorCategory: null,
          };
        });
        if (isMountedRef.current) {
          setGmailState(queuedState);
          setGmailSyncing(true);
          setGmailUiError(null);
        }

        try {
          const enqueued = await enqueueGmailBackgroundSync(mode);
          const nextStatus = enqueued?.state === 'RUNNING' ? 'running' : 'queued';
          const enqueuedId = enqueued?.workRequestId ?? null;
          const updated = await updateGmailSyncState((current) => {
            if (!current.account) return current;
            // Do not overwrite terminal status/result if this exact WorkManager job
            // already completed before the enqueue response resolved.
            const alreadyCompleted =
              Boolean(enqueuedId) &&
              current.lastResult?.workRequestId === enqueuedId &&
              !isGmailSyncActiveStatus(current.status);
            const alreadyAcknowledged =
              Boolean(enqueuedId) && current.lastShownManualResultId === enqueuedId;
            return {
              ...current,
              ...(alreadyCompleted ? {} : { status: nextStatus, lastMode: mode }),
              workRequestId: enqueuedId ?? current.workRequestId ?? null,
              ...(mode === 'manual' && enqueuedId && !alreadyAcknowledged
                ? { pendingManualWorkRequestId: enqueuedId }
                : {}),
            };
          });
          if (isMountedRef.current) {
            setGmailState(updated);
            setGmailSyncing(isGmailSyncActiveStatus(updated.status));
          }
          return { queued: true, state: updated };
        } catch (cause) {
          const failedState = await updateGmailSyncState((current) => {
            if (!current.account || current.status === 'running') {
              return current;
            }
            return {
              ...current,
              status: 'failed',
              activeSyncId: null,
              lastErrorCategory: 'state',
            };
          }).catch(() => ({
            ...reconciled,
            status: 'failed' as const,
            activeSyncId: null,
            lastErrorCategory: 'state' as const,
          }));
          if (isMountedRef.current) {
            setGmailState(failedState);
            setGmailSyncing(isGmailSyncActiveStatus(failedState.status));
            setGmailUiError(
              cause instanceof Error ? cause.message : 'Could not schedule Gmail sync.',
            );
          }
          throw cause;
        }
      }

      // Fallback path when native WorkManager module is unavailable.
      gmailOperationCount.current += 1;
      if (isMountedRef.current) {
        setGmailSyncing(true);
        setGmailUiError(null);
      }
      try {
        const result = await synchronizeGmailTransactions(db, oauthConfig, mode);
        const latestState = await getGmailSyncState();
        if (isMountedRef.current) setGmailState(latestState);
        try {
          await syncGoogleBackgroundScheduler();
        } catch (cause) {
          if (isMountedRef.current) {
            setGmailUiError(
              cause instanceof Error
                ? `Gmail synced, but background synchronization could not be scheduled: ${cause.message}`
                : 'Gmail synced, but background synchronization could not be scheduled.',
            );
          }
        }
        return result;
      } catch (cause) {
        let message = cause instanceof Error ? cause.message : 'Gmail synchronization failed.';
        try {
          const latestState = await getGmailSyncState();
          if (isMountedRef.current) setGmailState(latestState);
        } catch (stateCause) {
          message = `${message} Gmail connection state could not be refreshed: ${
            stateCause instanceof Error ? stateCause.message : 'unknown state error'
          }`;
        }
        if (isMountedRef.current) setGmailUiError(message);
        try {
          await syncGoogleBackgroundScheduler();
        } catch {
          console.warn('[gmail-sync] scheduler_update_failed');
        }
        throw cause;
      } finally {
        gmailOperationCount.current = Math.max(0, gmailOperationCount.current - 1);
        if (isMountedRef.current) setGmailSyncing(gmailOperationCount.current > 0);
      }
    },
    [appUnlocked, configurationError, oauthConfig],
  );

  const closeAuthFlow = useCallback(() => {
    promptStarted.current = false;
    setPendingAuth(false);
    setAuthLoginHint(undefined);
  }, []);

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
    setAuthLoginHint((metadata.account ?? gmailState.account)?.email);
    promptStarted.current = false;
    setPendingAuth(true);
  }, [configurationError, gmailState.account, metadata.account, oauthConfig]);

  const handlePromptReady = useCallback((prompt: (() => Promise<{ type: string }>) | null) => {
    setAuthPrompt((current) => (current === prompt ? current : prompt));
  }, []);

  const finishAuthorization = useCallback(() => {
    closeAuthFlow();
    setConnecting(false);
    setGmailConnecting(false);
  }, [closeAuthFlow]);

  useEffect(() => {
    if (!appUnlocked || tempCleanupDoneRef.current) return;
    tempCleanupDoneRef.current = true;
    cleanupStaleDriveBackupTempFiles();
  }, [appUnlocked]);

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
    if (!appUnlocked) return;
    return subscribeDriveBackupWorkState((event) => {
      if (!isMountedRef.current) return;
      if (event.state === 'RUNNING') {
        setBusy(true);
        setOperationType('backup');
        setMetadata((current) => ({ ...current, status: 'running' }));
      } else if (event.state !== 'ENQUEUED' && event.state !== 'BLOCKED') {
        if (!operationInProgress.current) {
          setBusy(false);
          setOperationType(null);
        }
        void refresh();
      }
    });
  }, [appUnlocked, refresh]);

  useEffect(() => {
    if (!appUnlocked) return;
    void refresh();
  }, [appUnlocked, refresh]);

  useEffect(() => {
    if (!appUnlocked) return;
    return subscribeGmailWorkState((event) => {
      if (!isMountedRef.current) return;
      if (event.state === 'RUNNING') {
        setGmailSyncing(true);
        setGmailState((current) => ({
          ...current,
          status: 'running',
          workRequestId: event.workRequestId ?? current.workRequestId ?? null,
          lastMode: event.mode ?? current.lastMode ?? null,
        }));
      } else if (event.state === 'ENQUEUED' || event.state === 'BLOCKED') {
        setGmailSyncing(true);
        setGmailState((current) => ({
          ...current,
          status: 'queued',
          workRequestId: event.workRequestId ?? current.workRequestId ?? null,
          lastMode: event.mode ?? current.lastMode ?? null,
        }));
      } else {
        void refreshGmail();
      }
    });
  }, [appUnlocked, refreshGmail]);

  useEffect(() => {
    if (!appUnlocked) return;
    void refreshGmail()
      .then(async () => {
        if (!appUnlocked) return;
        const [stored, intervalHours] = await Promise.all([
          getGmailSyncState(),
          getGmailSyncIntervalHours(),
        ]);
        if (oauthConfig && isGmailSyncDue({ ...stored, syncIntervalHours: intervalHours })) {
          await runGmailSync('automatic');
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
    if (!appUnlocked) return;
    const subscription = AppState.addEventListener('change', (state: AppStateStatus) => {
      if (state !== 'active') return;
      pendingAutoAttempt.current = null;
      void refresh().then(() => runAutomaticPendingBackup());
      void refreshGmail()
        .then(async () => {
          if (!appUnlocked) return;
          const [stored, intervalHours] = await Promise.all([
            getGmailSyncState(),
            getGmailSyncIntervalHours(),
          ]);
          if (oauthConfig && isGmailSyncDue({ ...stored, syncIntervalHours: intervalHours })) {
            await runGmailSync();
          }
        })
        .catch((cause: unknown) => {
          setGmailUiError(cause instanceof Error ? cause.message : 'Gmail synchronization failed.');
        });
    });
    return () => subscription.remove();
  }, [appUnlocked, oauthConfig, refresh, refreshGmail, runAutomaticPendingBackup, runGmailSync]);

  const handleUnifiedAuthTokens = useCallback(
    async (authentication: TokenResponse | null) => {
      // Unmount GoogleAuthFlow immediately so state updates during token/metadata
      // persistence can never mutate loginHint or trigger a second code exchange.
      // Keep connecting/gmailConnecting true until persistence, Drive setup, and
      // scheduler sync complete via finishAuthorization().
      closeAuthFlow();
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
        const savedEmailDetection = await getEmailDetectionEnabled();
        const [, updatedGmail] = await Promise.all([
          saveDriveBackupMetadata(baseDriveMetadata),
          updateGmailSyncState((current) => ({
            ...(current.account?.id === account.id ? current : DEFAULT_GMAIL_SYNC_STATE),
            account,
            connectionId:
              current.account?.id === account.id && current.connectionId
                ? current.connectionId
                : createId(),
            activeSyncId: null,
            status: hasGmailScope ? 'idle' : 'reconnect_required',
            lastErrorCategory: hasGmailScope ? null : 'authentication',
            detectionEnabled: savedEmailDetection,
          })),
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
        if (hasGmailScope && savedEmailDetection && appUnlocked) {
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
      closeAuthFlow,
      finishAuthorization,
      oauthConfig,
      runAutomaticPendingBackup,
      runGmailSync,
      tokenManager,
    ],
  );

  const disconnectUnified = useCallback(async () => {
    await cancelGmailBackgroundSync().catch(() => false);
    await cancelDriveBackgroundBackup().catch(() => false);
    await cancelScheduledDriveBackgroundBackup().catch(() => false);
    let previousConnectionId: string | null = null;
    try {
      previousConnectionId = (await getGmailSyncState()).connectionId;
    } catch {
      previousConnectionId = gmailState.connectionId;
    }
    let revocationError: unknown;
    if (tokenManager) {
      try {
        await tokenManager.revokeAndClearAll();
      } catch (cause) {
        revocationError = cause;
      }
    }
    await Promise.all([clearDriveBackupMetadata(), clearGmailSyncState()]);
    if (previousConnectionId) {
      try {
        const db = await getDatabase();
        await db.run('DELETE FROM app_settings WHERE key = ?', [
          `gmail_msg_retry_state:${previousConnectionId}`,
        ]);
      } catch {
        console.warn('[gmail-sync] disconnect_runtime_state_cleanup_failed');
      }
    }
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
  }, [gmailState.connectionId, tokenManager]);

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
      setOperationStage('downloading');
      setProgress(null);
      setUiError(null);
      try {
        const service = new GoogleDriveService(
          new GoogleApiClient(new GoogleTokenManager(oauthConfig)),
        );
        const downloaded = await service.downloadBackup(fileId, stored.folderId, (stage) => {
          setOperationStage(stage);
        });
        setOperationStage('preparing');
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
        setOperationStage(null);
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

  const pendingManualResult = useMemo<GmailSyncSummary | null>(() => {
    const queue = gmailState.pendingManualResults ?? [];
    for (const item of queue) {
      if (!item.workRequestId) continue;
      if (acknowledgedManualIds.has(item.workRequestId)) continue;
      if (gmailState.lastShownManualResultId === item.workRequestId) continue;
      return item;
    }
    return null;
  }, [acknowledgedManualIds, gmailState.lastShownManualResultId, gmailState.pendingManualResults]);

  const acknowledgeManualResult = useCallback((resultId: string | null) => {
    if (!resultId || acknowledgedManualIdsRef.current.has(resultId)) return;
    // Mark acknowledged synchronously to prevent duplicate popups across rapid remounts.
    acknowledgedManualIdsRef.current.add(resultId);
    setAcknowledgedManualIds((prev) => {
      if (prev.has(resultId)) return prev;
      const next = new Set(prev);
      next.add(resultId);
      return next;
    });
    void dismissGmailSyncNotification();
    void updateGmailSyncState((stored) => {
      if (!stored.account) return stored;
      const remaining = (stored.pendingManualResults ?? []).filter(
        (item) => item.workRequestId !== resultId,
      );
      return {
        ...stored,
        pendingManualResults: remaining,
        pendingManualWorkRequestId:
          stored.pendingManualWorkRequestId === resultId ? null : stored.pendingManualWorkRequestId,
        lastShownManualResultId: resultId,
      };
    })
      .then((updated) => {
        if (isMountedRef.current) setGmailState(updated);
      })
      .catch((cause) => {
        // Release the in-memory guard so the unacknowledged summary can be retried safely.
        acknowledgedManualIdsRef.current.delete(resultId);
        if (isMountedRef.current) {
          setAcknowledgedManualIds((prev) => {
            if (!prev.has(resultId)) return prev;
            const next = new Set(prev);
            next.delete(resultId);
            return next;
          });
          setGmailUiError(
            cause instanceof Error
              ? `Could not record sync summary acknowledgement: ${cause.message}`
              : 'Could not record sync summary acknowledgement.',
          );
        }
        console.warn('[gmail-sync] acknowledge_manual_result_failed');
      });
  }, []);

  const gmailController = useMemo<GoogleGmailController>(
    () => ({
      configured: Boolean(oauthConfig),
      configurationError,
      state: gmailState,
      loading: gmailLoading,
      connecting: gmailConnecting,
      syncing: gmailSyncing,
      detectionEnabled: emailDetectionEnabled,
      syncIntervalHours: gmailSyncIntervalHours,
      uiError: gmailUiError,
      pendingManualResult,
      acknowledgeManualResult,
      connect: connectGmail,
      disconnect: disconnectGmail,
      setDetectionEnabled: setEmailDetectionEnabled,
      setSyncIntervalHours: setGmailSyncIntervalHours,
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
      emailDetectionEnabled,
      gmailSyncIntervalHours,
      gmailUiError,
      pendingManualResult,
      acknowledgeManualResult,
      connectGmail,
      disconnectGmail,
      setEmailDetectionEnabled,
      setGmailSyncIntervalHours,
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
      operationStage,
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
      operationStage,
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
            loginHint={authLoginHint}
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
  // Freeze loginHint for the lifetime of this mounted auth session so rerenders
  // never regenerate GoogleAuthRequest or change its PKCE codeVerifier.
  const [sessionLoginHint] = useState(() => loginHint);
  const requestConfig = useMemo(
    () => ({
      androidClientId: config.androidClientId,
      webClientId: config.webClientId ?? undefined,
      scopes: googleUnifiedScopes(),
      ...(sessionLoginHint ? { loginHint: sessionLoginHint } : {}),
      extraParams: {
        prompt: sessionLoginHint ? 'consent' : 'select_account consent',
        include_granted_scopes: 'true',
      },
    }),
    [config.androidClientId, config.webClientId, sessionLoginHint],
  );
  const [request, response, promptAsync] = Google.useAuthRequest(requestConfig);
  const responseHandled = useRef(false);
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
    if (!response || responseHandled.current) return;
    if (response.type === 'success') {
      responseHandled.current = true;
      onResponse(response.authentication ?? null);
    } else if (response.type === 'cancel' || response.type === 'dismiss') {
      responseHandled.current = true;
      onCancelled();
    } else if (response.type === 'error') {
      responseHandled.current = true;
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
