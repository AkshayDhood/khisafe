import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { getDatabase } from '../core/database/connection/expoClient';
import { GoogleApiClient } from '../core/google/googleApiClient';
import { GOOGLE_DRIVE_SCOPE } from '../core/google/googlePermissions';
import { GoogleTokenManager } from '../core/google/googleTokenManager';
import { parseAndValidateBackup } from '../services/backup/backup';
import {
  acquireBackupOperationLock,
  BackupOperationBusyError,
  getActiveBackupOperation,
  subscribeBackupOperationLock,
  type BackupLockHandle,
} from '../services/backup/backupOperationLock';
import {
  disableAutoBackupForAuthUnavailable,
  DriveBackupBusyError,
  executeDriveBackup,
} from '../services/drive/driveBackupCoordinator';
import {
  cleanupStaleDriveBackupTempFiles,
  GoogleDriveService,
} from '../services/drive/googleDriveService';
import {
  DEFAULT_DRIVE_BACKUP_METADATA,
  getDriveBackupMetadata,
  saveDriveBackupMetadata,
  type DriveBackupMetadata,
} from '../services/drive/driveBackupState';
import { nextMonthlyBackupDate } from '../services/drive/driveBackupSchedule';
import {
  cancelDriveAutoBackupSchedule,
  syncDriveAutoBackupScheduler,
} from '../services/drive/driveBackupScheduler';
import {
  getDriveBackupWorkStatus,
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

  const isMountedRef = useRef(true);
  const tempCleanupDoneRef = useRef(false);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Reflect the global shared operation lock in React state immediately.
  useEffect(() => {
    const syncFromLock = (activeKind: ReturnType<typeof getActiveBackupOperation>) => {
      if (!isMountedRef.current) return;
      if (activeKind === null) {
        setBusy(false);
        setOperationType(null);
      } else if (activeKind === 'restore') {
        setBusy(true);
        setOperationType('restore');
      } else {
        setBusy(true);
        setOperationType('backup');
      }
    };
    syncFromLock(getActiveBackupOperation());
    return subscribeBackupOperationLock(syncFromLock);
  }, []);

  const tokenManager = useMemo(
    () => (oauthConfig ? new GoogleTokenManager(oauthConfig) : null),
    [oauthConfig],
  );

  const refresh = useCallback(async () => {
    try {
      const stored = await getDriveBackupMetadata();
      const workStatus = await getDriveBackupWorkStatus().catch(() => null);
      if (!isMountedRef.current) return;

      // If metadata was stuck in 'running' and neither WorkManager nor local lock is active,
      // reconcile display status back to its real persisted scheduling state.
      if (
        stored.status === 'running' &&
        !workStatus?.running &&
        getActiveBackupOperation() === null
      ) {
        const reconciled: DriveBackupMetadata = {
          ...stored,
          status: stored.automaticBackupEnabled
            ? 'scheduled'
            : stored.lastSuccessfulAt
              ? 'completed'
              : 'idle',
        };
        await saveDriveBackupMetadata(reconciled);
        if (isMountedRef.current) setMetadata(reconciled);
      } else {
        setMetadata(stored);
      }
      setUiError(null);
      await syncDriveAutoBackupScheduler();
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

  useEffect(() => {
    if (!appUnlocked || tempCleanupDoneRef.current) return;
    tempCleanupDoneRef.current = true;
    cleanupStaleDriveBackupTempFiles();
  }, [appUnlocked]);

  // Independently react to shared Google auth lifecycle events.
  useEffect(() => {
    if (!googleAuth) return;

    const unsubConnected = googleAuth.onConnected(async ({ account, grantedScopes }) => {
      const hasDriveScope = grantedScopes.includes(GOOGLE_DRIVE_SCOPE);
      const previous = await getDriveBackupMetadata();
      const isSameAccount = previous.account?.id === account.id;

      // Account switch policy: never silently transfer destination or auto-enable.
      // Reconnect policy: never automatically re-enable Auto Backup after reconnecting.
      const baseMetadata: DriveBackupMetadata = isSameAccount
        ? {
            ...previous,
            account,
            automaticBackupEnabled: false,
            nextScheduledAt: null,
            retryNextAt: null,
            cyclePeriod: null,
            attemptCount: 0,
            status: hasDriveScope
              ? previous.lastSuccessfulAt
                ? 'completed'
                : 'idle'
              : 'account_unavailable',
            lastErrorCategory: hasDriveScope ? null : 'authentication',
          }
        : {
            ...DEFAULT_DRIVE_BACKUP_METADATA,
            account,
            automaticBackupEnabled: false,
            status: hasDriveScope ? 'idle' : 'account_unavailable',
            lastErrorCategory: hasDriveScope ? null : 'authentication',
          };

      await cancelDriveAutoBackupSchedule();
      await saveDriveBackupMetadata(baseMetadata);
      if (isMountedRef.current) {
        setMetadata(baseMetadata);
        setUiError(
          hasDriveScope
            ? null
            : 'Google Drive permission was not granted. Reconnect Google to enable backup and restore.',
        );
      }

      if (hasDriveScope && tokenManager) {
        try {
          const drive = new GoogleDriveService(new GoogleApiClient(tokenManager));
          const location = await drive.inspectBackupLocation(
            baseMetadata.folderId,
            baseMetadata.fileId,
          );
          const updated: DriveBackupMetadata = {
            ...baseMetadata,
            folderId: location.folderId,
            fileId: location.fileId,
          };
          await saveDriveBackupMetadata(updated);
          if (isMountedRef.current) setMetadata(updated);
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
    });

    const unsubDisconnected = googleAuth.onDisconnected(async () => {
      await cancelDriveAutoBackupSchedule();
      await disableAutoBackupForAuthUnavailable().catch(() => undefined);
      await saveDriveBackupMetadata({ ...DEFAULT_DRIVE_BACKUP_METADATA });
      if (isMountedRef.current) {
        setMetadata({ ...DEFAULT_DRIVE_BACKUP_METADATA });
        setProgress(null);
        setOperationStage(null);
        setUiError(null);
      }
    });

    const unsubInvalidGrant = googleAuth.onInvalidGrant(async () => {
      await cancelDriveAutoBackupSchedule();
      try {
        const updated = await disableAutoBackupForAuthUnavailable();
        if (isMountedRef.current) setMetadata(updated);
      } catch {
        // State will refresh on next foreground cycle.
      }
      if (isMountedRef.current) {
        setUiError('Google account authorization is unavailable. Auto Backup has been disabled.');
      }
    });

    return () => {
      unsubConnected();
      unsubDisconnected();
      unsubInvalidGrant();
    };
  }, [googleAuth, tokenManager]);

  useEffect(() => {
    if (!appUnlocked) return;
    return subscribeDriveBackupWorkState((event) => {
      if (!isMountedRef.current) return;
      if (event.state === 'RUNNING') {
        setBusy(true);
        setOperationType('backup');
        setMetadata((current) => ({ ...current, status: 'running' }));
      } else if (event.state !== 'ENQUEUED' && event.state !== 'BLOCKED') {
        if (getActiveBackupOperation() === null) {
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
    const subscription = AppState.addEventListener('change', (state: AppStateStatus) => {
      if (state === 'active') {
        void refresh();
      }
    });
    return () => subscription.remove();
  }, [appUnlocked, refresh]);

  const runManualBackup = useCallback(async () => {
    if (!oauthConfig) {
      const message = configurationError ?? 'Google OAuth is not configured for this build.';
      setUiError(message);
      throw new Error(message);
    }
    if (getActiveBackupOperation() !== null) {
      throw new DriveBackupBusyError();
    }
    setProgress(0);
    setUiError(null);
    try {
      const db = await getDatabase();
      const updated = await executeDriveBackup(db, oauthConfig, 'manual', setProgress);
      if (isMountedRef.current) {
        setMetadata(updated);
      }
      await syncDriveAutoBackupScheduler();
    } catch (cause) {
      if (isMountedRef.current) {
        setMetadata(await getDriveBackupMetadata());
        setUiError(cause instanceof Error ? cause.message : 'Google Drive backup failed.');
      }
      throw cause;
    } finally {
      if (isMountedRef.current) {
        setProgress(null);
      }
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
      if (getActiveBackupOperation() !== null) {
        throw new DriveBackupBusyError();
      }
      const stored = await getDriveBackupMetadata();
      if (!stored.account) {
        throw new Error('Connect a Google account before downloading a Drive backup.');
      }

      let lock: BackupLockHandle | undefined;
      try {
        lock = await acquireBackupOperationLock(await getDatabase(), 'restore');
      } catch (cause) {
        if (cause instanceof BackupOperationBusyError) {
          throw new DriveBackupBusyError();
        }
        throw cause;
      }

      setBusy(true);
      setOperationType('restore');
      setOperationStage('downloading');
      setProgress(null);
      setUiError(null);
      let handoffSucceeded = false;
      try {
        const service = new GoogleDriveService(
          new GoogleApiClient(new GoogleTokenManager(oauthConfig)),
        );
        const downloaded = await service.downloadBackup(fileId, stored.folderId, (stage) => {
          setOperationStage(stage);
        });
        setOperationStage('preparing');
        const backup = parseAndValidateBackup(downloaded.content);
        handoffSucceeded = true;
        return {
          backup,
          file: downloaded.backup,
          lock,
        };
      } catch (cause) {
        setUiError(cause instanceof Error ? cause.message : 'Could not download the Drive backup.');
        throw cause;
      } finally {
        if (!handoffSucceeded) {
          await lock.release();
        }
        if (getActiveBackupOperation() === null) {
          setBusy(false);
          setOperationType(null);
        }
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
      // Missed schedule policy: never run a catch-up backup on re-enable.
      // Always compute the next 1st-of-month 8:30 AM local time occurrence.
      const nextScheduled = enabled ? nextMonthlyBackupDate(new Date()).toISOString() : null;
      const updated: DriveBackupMetadata = {
        ...stored,
        automaticBackupEnabled: enabled,
        nextScheduledAt: nextScheduled,
        cyclePeriod: enabled ? stored.cyclePeriod : null,
        attemptCount: enabled ? stored.attemptCount : 0,
        retryNextAt: null,
        status: enabled
          ? stored.status === 'running'
            ? 'running'
            : 'scheduled'
          : stored.status === 'running'
            ? 'running'
            : stored.lastSuccessfulAt
              ? 'completed'
              : 'idle',
        lastErrorCategory: enabled ? stored.lastErrorCategory : null,
      };
      await saveDriveBackupMetadata(updated);
      setMetadata(updated);
      setUiError(null);
      try {
        await syncDriveAutoBackupScheduler();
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
