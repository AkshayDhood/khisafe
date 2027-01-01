import * as SecureStore from 'expo-secure-store';
import type { DbClient } from '../../core/database/connection/adapter';
import {
  GoogleApiClient,
  GoogleApiError,
  type GoogleApiErrorCategory,
} from '../../core/google/googleApiClient';
import type { GoogleOAuthConfig } from '../../core/google/googleOAuthConfig';
import {
  GoogleReauthorizationRequiredError,
  GoogleTokenManager,
} from '../../core/google/googleTokenManager';
import { createBackup } from '../backup/backup';
import {
  acquireBackupOperationLock,
  BackupOperationBusyError,
  BackupOperationLockLostError,
} from '../backup/backupOperationLock';
import { GoogleDriveService } from './googleDriveService';
import {
  DRIVE_BACKUP_MAX_ATTEMPTS,
  DRIVE_BACKUP_RETRY_DELAYS_MINUTES,
  getDriveBackupMetadata,
  saveDriveBackupMetadata,
  type DriveBackupErrorCategory,
  type DriveBackupMetadata,
} from './driveBackupState';
import { monthlyBackupPeriod, nextMonthlyBackupDate } from './driveBackupSchedule';
import {
  notifyAutoBackupAccountDisconnected,
  notifyAutoBackupCompleted,
  notifyAutoBackupFailed,
  notifyAutoBackupRunning,
} from './driveBackupNotifications';

export type DriveBackupSource = 'manual' | 'automatic';
export type DriveBackupProgress = (progress: number) => void;

export type DriveBackupFailureDisposition =
  | 'retry_1m'
  | 'retry_2m'
  | 'wait_network'
  | 'auth_disabled'
  | 'exhausted'
  | 'failed';

export class DriveBackupBusyError extends Error {
  constructor() {
    super('Another backup or restore operation is already running.');
    this.name = 'DriveBackupBusyError';
  }
}

export class DriveBackupOperationError extends Error {
  constructor(
    readonly category: DriveBackupErrorCategory,
    message: string,
    readonly disposition: DriveBackupFailureDisposition,
  ) {
    super(message);
    this.name = 'DriveBackupOperationError';
  }
}

/**
 * Disables automatic backup, clears the scheduled timestamp, and emits the
 * single state-based notification explaining Google authorization is unavailable.
 * Does NOT consume a retry attempt.
 */
export async function disableAutoBackupForAuthUnavailable(): Promise<DriveBackupMetadata> {
  const current = await getDriveBackupMetadata();
  const wasEnabled = current.automaticBackupEnabled;
  const updated: DriveBackupMetadata = {
    ...current,
    automaticBackupEnabled: false,
    nextScheduledAt: null,
    retryNextAt: null,
    cyclePeriod: null,
    attemptCount: 0,
    status: 'account_unavailable',
    lastErrorCategory: 'authentication',
  };
  await saveDriveBackupMetadata(updated);
  if (wasEnabled) {
    await notifyAutoBackupAccountDisconnected();
  }
  return updated;
}

/**
 * Executes either a manual or automatic Google Drive backup using the ONE shared
 * `createBackup(db)` engine and the ONE shared `backup_operation_lock`.
 */
export async function executeDriveBackup(
  db: DbClient,
  config: GoogleOAuthConfig,
  source: DriveBackupSource,
  onProgress?: DriveBackupProgress,
): Promise<DriveBackupMetadata> {
  const initialMetadata = await getDriveBackupMetadata();
  if (!initialMetadata.account) {
    throw new DriveBackupOperationError(
      'authentication',
      'Connect a Google account before creating a Drive backup.',
      'auth_disabled',
    );
  }

  if (source === 'automatic' && !initialMetadata.automaticBackupEnabled) {
    return initialMetadata;
  }

  const lockKind = source === 'automatic' ? 'automatic_backup' : 'manual_backup';
  let lock;
  try {
    lock = await acquireBackupOperationLock(db, lockKind);
  } catch (cause) {
    if (cause instanceof BackupOperationBusyError) {
      throw new DriveBackupBusyError();
    }
    throw cause;
  }

  let metadata = initialMetadata;
  const now = new Date();
  const activePeriod = source === 'automatic' ? monthlyBackupPeriod(now) : null;
  let currentAttempt = metadata.attemptCount;

  try {
    metadata = await getDriveBackupMetadata();
    await lock.assertOwned();

    if (!metadata.account) {
      throw new DriveBackupOperationError(
        'authentication',
        'Connect a Google account before creating a Drive backup.',
        'auth_disabled',
      );
    }
    const accountId = metadata.account.id;
    if (source === 'automatic' && !metadata.automaticBackupEnabled) {
      return metadata;
    }

    if (source === 'automatic' && activePeriod !== null) {
      if (metadata.exhaustedPeriod === activePeriod) {
        return metadata;
      }
      const isFreshCycle = metadata.cyclePeriod !== activePeriod;
      currentAttempt = isFreshCycle ? 0 : metadata.attemptCount;
      if (currentAttempt >= DRIVE_BACKUP_MAX_ATTEMPTS) {
        return metadata;
      }
    }

    const runningMetadata: DriveBackupMetadata = {
      ...metadata,
      status: 'running',
      lastAttemptAt: now.toISOString(),
      lastBackupSource: source,
      lastErrorCategory: null,
      ...(source === 'automatic' && activePeriod !== null
        ? {
            cyclePeriod: activePeriod,
            attemptCount: currentAttempt,
            retryNextAt: null,
          }
        : {}),
    };
    metadata = runningMetadata;
    await saveDriveBackupMetadata(metadata);
    await lock.assertOwned();

    if (source === 'automatic') {
      await notifyAutoBackupRunning();
    }

    const payload = await db.withTransaction((transactionDb) => createBackup(transactionDb));
    await lock.assertOwned();
    const json = JSON.stringify(payload);
    if (typeof json !== 'string') {
      throw new Error('The generated backup could not be serialized.');
    }
    onProgress?.(0);

    // Verify the live connected Google account still matches the target Drive backup account
    // immediately before uploading to prevent cross-account upload races.
    const liveIdentityRaw = await SecureStore.getItemAsync('google_account_identity');
    const liveIdentity = liveIdentityRaw
      ? (JSON.parse(liveIdentityRaw) as { id?: string } | null)
      : null;
    if (!liveIdentity?.id || liveIdentity.id !== accountId) {
      throw new GoogleReauthorizationRequiredError(
        'Connected Google account changed. Re-enable Auto Backup for the new account.',
      );
    }

    const tokenManager = new GoogleTokenManager(config, 'drive', accountId);
    const drive = new GoogleDriveService(new GoogleApiClient(tokenManager));

    if (source === 'automatic') {
      // Safe replacement: upload new -> verify -> promote & persist -> delete previous.
      const upload = await drive.uploadAutomaticBackup(
        json,
        metadata.folderId,
        (progress) => onProgress?.(progress),
        lock.signal,
      );
      await lock.assertOwned();

      const successTime = new Date();
      const nextScheduled = nextMonthlyBackupDate(successTime).toISOString();
      const promoted: DriveBackupMetadata = {
        ...metadata,
        folderId: upload.folderId,
        autoFileId: upload.fileId,
        lastFileSize: upload.fileSize,
        lastSuccessfulAt: successTime.toISOString(),
        lastAutoSuccessfulAt: successTime.toISOString(),
        lastAttemptAt: successTime.toISOString(),
        lastBackupSource: 'automatic',
        nextScheduledAt: metadata.automaticBackupEnabled ? nextScheduled : null,
        cyclePeriod: null,
        attemptCount: 0,
        retryNextAt: null,
        exhaustedPeriod: null,
        status: 'completed',
        lastErrorCategory: null,
      };
      // Promote BEFORE deleting previous automatic backup.
      await saveDriveBackupMetadata(promoted);
      metadata = promoted;

      // Best-effort cleanup of previous automatic backup file(s). Manual backups are untouched.
      await drive
        .cleanupPreviousAutomaticBackups(upload.folderId, upload.fileId, lock.signal)
        .catch(() => undefined);

      await notifyAutoBackupCompleted();
      return promoted;
    }

    // Manual backup keeps its exact existing file & retention behavior.
    const upload = await drive.uploadBackup(
      json,
      metadata.folderId,
      metadata.fileId,
      (progress) => onProgress?.(progress),
      lock.signal,
    );
    await lock.assertOwned();

    const successTime = new Date();
    const success: DriveBackupMetadata = {
      ...metadata,
      folderId: upload.folderId,
      fileId: upload.fileId,
      lastFileSize: upload.fileSize,
      lastSuccessfulAt: successTime.toISOString(),
      lastAttemptAt: successTime.toISOString(),
      lastBackupSource: 'manual',
      status: metadata.automaticBackupEnabled ? metadata.status : 'completed',
      lastErrorCategory: null,
    };
    if (success.status === 'running') {
      success.status = 'completed';
    }
    await saveDriveBackupMetadata(success);
    return success;
  } catch (cause) {
    if (cause instanceof BackupOperationLockLostError || lock.signal.aborted) {
      throw new DriveBackupOperationError(
        'state',
        'The backup lock was lost before the backup could finish.',
        'wait_network',
      );
    }

    const classified = classifyFailure(cause);

    // 1. Authentication failure: disable Auto Backup, cancel schedule, DO NOT consume retries.
    if (classified.category === 'authentication') {
      if (source === 'automatic') {
        await disableAutoBackupForAuthUnavailable();
      } else {
        await saveDriveBackupMetadata({
          ...metadata,
          status: 'account_unavailable',
          lastErrorCategory: 'authentication',
        });
      }
      throw new DriveBackupOperationError('authentication', classified.message, 'auth_disabled');
    }

    // 2. Network unavailability / interruption: NOT a backup failure; DO NOT consume retries.
    if (classified.category === 'network' && source === 'automatic') {
      await saveDriveBackupMetadata({
        ...metadata,
        status: 'scheduled',
        lastErrorCategory: null,
        cyclePeriod: activePeriod,
        attemptCount: currentAttempt,
        retryNextAt: null,
      });
      throw new DriveBackupOperationError('network', classified.message, 'wait_network');
    }

    // 3. Genuine automatic backup failure: consume 1 attempt (max 3 total per monthly cycle).
    if (source === 'automatic' && activePeriod !== null) {
      const attemptAt = new Date();
      const consumedAttempts = currentAttempt + 1;

      if (classified.eligibleForRetry && consumedAttempts < DRIVE_BACKUP_MAX_ATTEMPTS) {
        const delayMinutes = DRIVE_BACKUP_RETRY_DELAYS_MINUTES[consumedAttempts - 1];
        const retryAt = new Date(attemptAt.getTime() + delayMinutes * 60_000).toISOString();
        await saveDriveBackupMetadata({
          ...metadata,
          status: 'scheduled',
          lastAttemptAt: attemptAt.toISOString(),
          lastBackupSource: 'automatic',
          lastErrorCategory: classified.category,
          cyclePeriod: activePeriod,
          attemptCount: consumedAttempts,
          retryNextAt: retryAt,
        });
        const disposition: DriveBackupFailureDisposition =
          consumedAttempts === 1 ? 'retry_1m' : 'retry_2m';
        throw new DriveBackupOperationError(classified.category, classified.message, disposition);
      }

      // 3rd attempt failed (or non-retryable failure): stop retrying for this cycle,
      // notify user, and wait until the next first-of-month occurrence.
      const nextMonth = nextMonthlyBackupDate(attemptAt).toISOString();
      await saveDriveBackupMetadata({
        ...metadata,
        status: 'failed',
        lastAttemptAt: attemptAt.toISOString(),
        lastBackupSource: 'automatic',
        lastErrorCategory: classified.category,
        cyclePeriod: activePeriod,
        attemptCount: Math.min(consumedAttempts, DRIVE_BACKUP_MAX_ATTEMPTS),
        retryNextAt: null,
        exhaustedPeriod: activePeriod,
        nextScheduledAt: metadata.automaticBackupEnabled ? nextMonth : null,
      });
      if (consumedAttempts >= DRIVE_BACKUP_MAX_ATTEMPTS) {
        await notifyAutoBackupFailed();
      }
      throw new DriveBackupOperationError(
        classified.category,
        classified.message,
        consumedAttempts >= DRIVE_BACKUP_MAX_ATTEMPTS ? 'exhausted' : 'failed',
      );
    }

    // Manual backup failure does not affect automatic backup attempt accounting.
    const nextStatus = metadata.automaticBackupEnabled ? 'scheduled' : 'failed';
    await saveDriveBackupMetadata({
      ...metadata,
      status: nextStatus,
      lastAttemptAt: new Date().toISOString(),
      lastBackupSource: 'manual',
      lastErrorCategory: classified.category,
    });
    throw new DriveBackupOperationError(classified.category, classified.message, 'failed');
  } finally {
    await lock.release();
  }
}

function classifyFailure(cause: unknown): {
  category: DriveBackupErrorCategory;
  message: string;
  eligibleForRetry: boolean;
} {
  if (cause instanceof GoogleReauthorizationRequiredError) {
    return { category: 'authentication', message: cause.message, eligibleForRetry: false };
  }
  if (cause instanceof GoogleApiError) {
    const category = mapGoogleErrorCategory(cause.category);
    const eligibleForRetry =
      category !== 'authentication' &&
      category !== 'permission' &&
      category !== 'quota' &&
      category !== 'storage' &&
      category !== 'network';
    return { category, message: cause.message, eligibleForRetry };
  }
  if (cause instanceof DriveBackupOperationError) {
    return {
      category: cause.category,
      message: cause.message,
      eligibleForRetry: cause.disposition === 'retry_1m' || cause.disposition === 'retry_2m',
    };
  }
  return {
    category: 'backup',
    message: cause instanceof Error ? cause.message : 'Could not create or upload the backup.',
    eligibleForRetry: true,
  };
}

function mapGoogleErrorCategory(category: GoogleApiErrorCategory): DriveBackupErrorCategory {
  return category === 'not_found' ? 'api' : category;
}
