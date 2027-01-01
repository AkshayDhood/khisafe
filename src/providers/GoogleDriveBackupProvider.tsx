import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { getDatabase } from '../core/database/connection/expoClient';
import { GoogleApiClient } from '../core/google/googleApiClient';
import { GOOGLE_DRIVE_SCOPE } from '../core/google/googlePermissions';
import { GoogleTokenManager } from '../core/google/googleTokenManager';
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
import { useGoogleAuth } from './GoogleAuthContext';
import {
  GoogleDriveBackupContext,
  type DriveRestoreStage,
  type GoogleDriveBackupController,
} from './GoogleDriveBackupContext';

/**
 * Independent Google Drive Backup & Restore feature provider.
 *
 * Consumes shared Google authentication strictly via [useGoogleAuth].
 * Has zero dependency on Gmail Sync.
 */
export function GoogleDriveBackupProvider({
  appUnlocked,
  children,
}: {
  appUnlocked: boolean;
  children: ReactNode;
}) {
  const googleAuth = useGoogleAuth();
  const oauthConfig = googleAuth?.oauthConfig ?? null;
  const configurationError = googleAuth?.configurationError ?? null;

  const [metadata, setMetadata] = useState<DriveBackupMetadata>(DEFAULT_DRIVE_BACKUP_METADATA);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [operationType, setOperationType] = useState<'backup' | 'restore' | null>(null);
  const [operationStage, setOperationStage] = useState<DriveRestoreStage | null>(null);
  const [listingBackups, setListingBackups] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [uiError, setUiError] = useState<string | null>(null);

  const operationInProgress = useRef(false);
  const pendingAutoAttempt = useRef<string | null>(null);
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

  const refresh = useCallback(async () => {
    try {
      let stored = await getDriveBackupMetadata();
      const workStatus = await getDriveBackupWorkStatus().catch(() => null);
      if (stored.status === 'running' && !workStatus?.running && !operationInProgress.current) {
        stored = await recoverAbandonedDriveBackup(await getDatabase());
      }
      if (!isMountedRef.current) return;
      setMetadata(stored);
      setUiError(null);
      await syncGoogleBackgroundScheduler();
    } catch (cause) {
      if (isMountedRef.current) {
        setUiError(
          cause instanceof Error ? cause.message : 'Could not load Google Drive settings.',
        );
      }
    } finally {
      if (isMountedRef.current) setLoading(false);
    }
  }, []);

  const runAutomaticPendingBackup = useCallback(async () => {
    if (!appUnlocked || !oauthConfig || operationInProgress.current) return;
    let stored: DriveBackupMetadata;
    try {
      stored = await getDriveBackupMetadata();
    } catch (cause) {
      if (isMountedRef.current) {
        setUiError(
          cause instanceof Error ? cause.message : 'Could not load Google Drive settings.',
        );
      }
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
      if (isMountedRef.current) {
        setMetadata(updated);
        setUiError(null);
      }
      await syncGoogleBackgroundScheduler();
    } catch (cause) {
      if (isMountedRef.current) {
        setMetadata(await getDriveBackupMetadata());
        if (!(cause instanceof DriveBackupBusyError)) {
          setUiError(cause instanceof Error ? cause.message : 'Automatic backup needs attention.');
        }
      }
    } finally {
      operationInProgress.current = false;
      if (isMountedRef.current) {
        setBusy(false);
        setOperationType(null);
      }
    }
  }, [appUnlocked, oauthConfig]);

  const resumePendingAutomaticBackup = useCallback(async () => {
    pendingAutoAttempt.current = null;
    await runAutomaticPendingBackup();
  }, [runAutomaticPendingBackup]);

  useEffect(() => {
    if (!appUnlocked || tempCleanupDoneRef.current) return;
    tempCleanupDoneRef.current = true;
    cleanupStaleDriveBackupTempFiles();
  }, [appUnlocked]);

  // Independently react to shared Google auth events.
  useEffect(() => {
    if (!googleAuth) return;
    const unsubConnected = googleAuth.onConnected(async ({ account, grantedScopes }) => {
      const hasDriveScope = grantedScopes.includes(GOOGLE_DRIVE_SCOPE);
      const previousDrive = await getDriveBackupMetadata();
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
      await saveDriveBackupMetadata(baseDriveMetadata);
      if (isMountedRef.current) {
        setMetadata(baseDriveMetadata);
        setUiError(
          hasDriveScope
            ? null
            : 'Google Drive permission was not granted. Reconnect Google to enable backup and restore.',
        );
      }

      let updatedDrive = baseDriveMetadata;
      if (hasDriveScope && tokenManager) {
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
          if (isMountedRef.current) setMetadata(updatedDrive);
        } catch (driveCause) {
          if (isMountedRef.current) {
            setUiError(
              driveCause instanceof Error
                ? `Connected to Google, but Drive backup folder inspection failed: ${driveCause.message}`
                : 'Connected to Google, but Drive backup folder inspection failed.',
            );
          }
        }
      }

      await syncGoogleBackgroundScheduler().catch(() => undefined);

      if (
        hasDriveScope &&
        updatedDrive.automaticBackupEnabled &&
        updatedDrive.pendingPeriod &&
        appUnlocked
      ) {
        pendingAutoAttempt.current = null;
        void runAutomaticPendingBackup();
      }
    });

    const unsubDisconnected = googleAuth.onDisconnected(async () => {
      await cancelDriveBackgroundBackup().catch(() => false);
      await cancelScheduledDriveBackgroundBackup().catch(() => false);
      await clearDriveBackupMetadata();
      if (isMountedRef.current) {
        setMetadata({ ...DEFAULT_DRIVE_BACKUP_METADATA });
        setBusy(false);
        setOperationType(null);
        setOperationStage(null);
        setProgress(null);
        setUiError(null);
      }
      await syncGoogleBackgroundScheduler().catch(() => undefined);
    });

    const unsubInvalidGrant = googleAuth.onInvalidGrant(async () => {
      try {
        const drive = await getDriveBackupMetadata();
        if (drive.account && drive.status !== 'reconnect_required') {
          const updated: DriveBackupMetadata = {
            ...drive,
            status: 'reconnect_required',
            lastErrorCategory: 'authentication',
          };
          await saveDriveBackupMetadata(updated);
          if (isMountedRef.current) setMetadata(updated);
        } else if (isMountedRef.current) {
          setMetadata(drive);
        }
        await syncGoogleBackgroundScheduler().catch(() => undefined);
      } catch {
        // State will refresh on next foreground/refresh cycle.
      }
      if (isMountedRef.current) {
        setUiError(
          'Google Account authorization is no longer valid. Reconnect Google Account to continue.',
        );
      }
    });

    return () => {
      unsubConnected();
      unsubDisconnected();
      unsubInvalidGrant();
    };
  }, [appUnlocked, googleAuth, runAutomaticPendingBackup, tokenManager]);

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
    if (!appUnlocked) {
      pendingAutoAttempt.current = null;
      return;
    }
    void runAutomaticPendingBackup();
  }, [appUnlocked, metadata.pendingPeriod, metadata.status, runAutomaticPendingBackup]);

  // Independent Drive AppState listener.
  useEffect(() => {
    if (!appUnlocked) return;
    const subscription = AppState.addEventListener('change', (state: AppStateStatus) => {
      if (state !== 'active') return;
      pendingAutoAttempt.current = null;
      void refresh().then(() => runAutomaticPendingBackup());
    });
    return () => subscription.remove();
  }, [appUnlocked, refresh, runAutomaticPendingBackup]);

  const runManualBackup = useCallback(async () => {
    if (!oauthConfig) {
      const message = configurationError ?? 'Google OAuth is not configured for this build.';
      setUiError(message);
      throw new Error(message);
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

  const controller = useMemo<GoogleDriveBackupController>(
    () => ({
      state: metadata,
      loading,
      busy,
      operationType,
      operationStage,
      listingBackups,
      progress,
      uiError,
      runManualBackup,
      listBackups,
      downloadBackup,
      resumePendingAutomaticBackup,
      setAutomaticBackupEnabled,
      refresh,
    }),
    [
      metadata,
      loading,
      busy,
      operationType,
      operationStage,
      listingBackups,
      progress,
      uiError,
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
      {children}
    </GoogleDriveBackupContext.Provider>
  );
}
