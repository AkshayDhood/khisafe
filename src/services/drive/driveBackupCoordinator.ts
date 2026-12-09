import type { DbClient } from '../../core/database/connection/adapter';
import {
  GoogleApiError,
  GoogleApiClient,
  type GoogleApiErrorCategory,
} from '../../core/google/googleApiClient';
import type { GoogleOAuthConfig } from '../../core/google/googleOAuthConfig';
import {
  GoogleReauthorizationRequiredError,
  GoogleTokenManager,
} from '../../core/google/googleTokenManager';
import { createId } from '../../shared/utils/ids';
import { BackupRequiresVaultUnlockError, createBackup } from '../backup/backup';
import { GoogleDriveService } from './googleDriveService';
import {
  DEFAULT_DRIVE_BACKUP_METADATA,
  getDriveBackupMetadata,
  saveDriveBackupMetadata,
  type DriveBackupErrorCategory,
  type DriveBackupMetadata,
} from './driveBackupState';
import { isBackupDue, monthlyBackupPeriod, nextMonthlyBackupDate } from './driveBackupSchedule';
import { notifyDriveBackupStatus } from './driveBackupNotifications';

const BACKUP_LOCK_KEY = 'drive_backup_runtime_lock';
const BACKUP_LOCK_TTL_MS = 60 * 60 * 1000;
const activeBackupLockOwners = new Set<string>();

export type DriveBackupSource = 'manual' | 'automatic';
export type DriveBackupProgress = (progress: number) => void;

export class DriveBackupBusyError extends Error {
  constructor() {
    super('A Google Drive backup is already running.');
    this.name = 'DriveBackupBusyError';
  }
}

export class DriveBackupOperationError extends Error {
  constructor(
    readonly category: DriveBackupErrorCategory,
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'DriveBackupOperationError';
  }
}

export async function recoverAbandonedDriveBackup(db: DbClient): Promise<DriveBackupMetadata> {
  let recovered: DriveBackupMetadata = DEFAULT_DRIVE_BACKUP_METADATA;
  await db.withExclusiveTransaction(async (transactionDb) => {
    const lock = await transactionDb.get<{ value: string }>(
      'SELECT value FROM app_settings WHERE key = ?',
      [BACKUP_LOCK_KEY],
    );
    if (lock) {
      try {
        const parsed = JSON.parse(lock.value) as { owner?: string };
        if (parsed.owner && activeBackupLockOwners.has(parsed.owner)) {
          recovered = await getDriveBackupMetadata();
          return;
        }
      } catch {
        // A malformed lease cannot represent an active backup.
      }
      await transactionDb.run('DELETE FROM app_settings WHERE key = ?', [BACKUP_LOCK_KEY]);
    }

    recovered = await getDriveBackupMetadata();
    if (recovered.status !== 'running') return;
    const canRetry = recovered.automaticBackupEnabled && Boolean(recovered.pendingPeriod);
    recovered = {
      ...recovered,
      status: canRetry ? 'pending' : 'failed',
      lastErrorCategory: canRetry ? 'network' : 'backup',
    };
    await saveDriveBackupMetadata(recovered);
  });
  return recovered;
}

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
      false,
    );
  }

  if (source === 'automatic' && !initialMetadata.automaticBackupEnabled) {
    return initialMetadata;
  }

  const lockOwner = createId();
  if (!(await acquireBackupLock(db, lockOwner))) throw new DriveBackupBusyError();

  let metadata = initialMetadata;
  let pendingPeriod: string | null = null;

  try {
    metadata = await getDriveBackupMetadata();
    if (!metadata.account) {
      throw new DriveBackupOperationError(
        'authentication',
        'Connect a Google account before creating a Drive backup.',
        false,
      );
    }
    if (source === 'automatic' && !metadata.automaticBackupEnabled) return metadata;

    const now = new Date();
    const backupIsDue = isBackupDue(metadata.nextScheduledAt, now);
    pendingPeriod =
      metadata.pendingPeriod ??
      (backupIsDue && metadata.nextScheduledAt
        ? monthlyBackupPeriod(new Date(metadata.nextScheduledAt))
        : null);
    metadata = {
      ...metadata,
      status: 'running',
      lastErrorCategory: null,
      pendingPeriod: pendingPeriod ?? (source === 'automatic' ? monthlyBackupPeriod(now) : null),
    };
    await saveDriveBackupMetadata(metadata);

    const payload = await db.withTransaction((transactionDb) => createBackup(transactionDb));
    const json = JSON.stringify(payload);
    onProgress?.(0);

    const tokenManager = new GoogleTokenManager(config);
    const drive = new GoogleDriveService(new GoogleApiClient(tokenManager));
    const upload = await drive.uploadBackup(json, metadata.folderId, metadata.fileId, (progress) =>
      onProgress?.(progress),
    );
    const successTime = new Date();
    const shouldAdvanceSchedule =
      metadata.automaticBackupEnabled && (backupIsDue || Boolean(metadata.pendingPeriod));
    const success: DriveBackupMetadata = {
      ...metadata,
      folderId: upload.folderId,
      fileId: upload.fileId,
      lastFileSize: upload.fileSize,
      lastSuccessfulAt: successTime.toISOString(),
      nextScheduledAt: shouldAdvanceSchedule
        ? nextMonthlyBackupDate(successTime, metadata.monthlyBackupDay).toISOString()
        : metadata.nextScheduledAt,
      pendingPeriod: null,
      status: 'success',
      lastErrorCategory: null,
      lastNotifiedEvent: null,
    };
    await saveDriveBackupMetadata(success);

    if (source === 'automatic') {
      await notifyDriveBackupStatus(
        db,
        'Khisafe backup complete',
        'Your Google Drive backup is up to date.',
      );
    }
    return success;
  } catch (cause) {
    const failed = await recordBackupFailure(db, metadata, source, pendingPeriod, cause);
    if (
      source === 'automatic' &&
      failed.category !== 'network' &&
      failed.category !== 'rate_limit' &&
      failed.category !== 'server'
    ) {
      await notifyBackupFailureOnce(db, failed.metadata, failed.category);
    }
    throw new DriveBackupOperationError(failed.category, failed.message, failed.retryable);
  } finally {
    await releaseBackupLock(db, lockOwner);
  }
}

async function recordBackupFailure(
  db: DbClient,
  metadata: DriveBackupMetadata,
  source: DriveBackupSource,
  pendingPeriod: string | null,
  cause: unknown,
): Promise<{
  category: DriveBackupErrorCategory;
  message: string;
  retryable: boolean;
  metadata: DriveBackupMetadata;
}> {
  const failure = classifyBackupFailure(cause);
  const status =
    failure.category === 'vault_locked'
      ? 'vault_unlock_required'
      : failure.category === 'authentication'
        ? 'reconnect_required'
        : source === 'automatic' && failure.retryable
          ? 'pending'
          : 'failed';
  const eventKey = `${pendingPeriod ?? 'manual'}:${failure.category}`;
  const nextMetadata: DriveBackupMetadata = {
    ...metadata,
    status,
    lastErrorCategory: failure.category,
    pendingPeriod:
      source === 'automatic' || isBackupDue(metadata.nextScheduledAt, new Date())
        ? (pendingPeriod ?? monthlyBackupPeriod(new Date()))
        : metadata.pendingPeriod,
    lastNotifiedEvent:
      metadata.lastNotifiedEvent === eventKey ? eventKey : metadata.lastNotifiedEvent,
  };
  await saveDriveBackupMetadata(nextMetadata);
  return { ...failure, metadata: nextMetadata };
}

async function notifyBackupFailureOnce(
  db: DbClient,
  metadata: DriveBackupMetadata,
  category: DriveBackupErrorCategory,
): Promise<void> {
  const eventKey = `${metadata.pendingPeriod ?? 'manual'}:${category}`;
  if (metadata.lastNotifiedEvent === eventKey) return;

  const message =
    category === 'vault_locked'
      ? 'Open Khisafe and unlock your Vault to finish the scheduled backup.'
      : category === 'authentication'
        ? 'Reconnect your Google account to continue automatic backups.'
        : category === 'storage' || category === 'quota'
          ? 'Google Drive needs more available storage before Khisafe can back up.'
          : 'Open Khisafe Settings to review and retry the Google Drive backup.';
  await notifyDriveBackupStatus(db, 'Khisafe backup needs attention', message);
  await saveDriveBackupMetadata({ ...metadata, lastNotifiedEvent: eventKey });
}

function classifyBackupFailure(cause: unknown): {
  category: DriveBackupErrorCategory;
  message: string;
  retryable: boolean;
} {
  if (cause instanceof BackupRequiresVaultUnlockError) {
    return { category: 'vault_locked', message: cause.message, retryable: false };
  }
  if (cause instanceof GoogleReauthorizationRequiredError) {
    return { category: 'authentication', message: cause.message, retryable: false };
  }
  if (cause instanceof GoogleApiError) {
    return {
      category: mapGoogleErrorCategory(cause.category),
      message: cause.message,
      retryable: cause.retryable,
    };
  }
  if (cause instanceof DriveBackupOperationError) {
    return { category: cause.category, message: cause.message, retryable: cause.retryable };
  }
  return {
    category: 'backup',
    message: cause instanceof Error ? cause.message : 'Could not create or upload the backup.',
    retryable: false,
  };
}

function mapGoogleErrorCategory(category: GoogleApiErrorCategory): DriveBackupErrorCategory {
  return category === 'not_found' ? 'api' : category;
}

async function acquireBackupLock(db: DbClient, owner: string): Promise<boolean> {
  const now = Date.now();
  let acquired = false;
  await db.withExclusiveTransaction(async (transactionDb) => {
    const lock = await transactionDb.get<{ value: string }>(
      'SELECT value FROM app_settings WHERE key = ?',
      [BACKUP_LOCK_KEY],
    );
    if (lock) {
      try {
        const parsed = JSON.parse(lock.value) as { expiresAt?: number };
        if (typeof parsed.expiresAt === 'number' && parsed.expiresAt > now) return;
      } catch {
        // A malformed or abandoned lease is safe to replace under the exclusive transaction.
      }
    }
    await transactionDb.run(
      `INSERT INTO app_settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      [BACKUP_LOCK_KEY, JSON.stringify({ owner, expiresAt: now + BACKUP_LOCK_TTL_MS })],
    );
    acquired = true;
  });
  if (acquired) activeBackupLockOwners.add(owner);
  return acquired;
}

async function releaseBackupLock(db: DbClient, owner: string): Promise<void> {
  try {
    const lock = await db.get<{ value: string }>('SELECT value FROM app_settings WHERE key = ?', [
      BACKUP_LOCK_KEY,
    ]);
    if (!lock) return;
    const parsed = JSON.parse(lock.value) as { owner?: string };
    if (parsed.owner === owner) {
      await db.run('DELETE FROM app_settings WHERE key = ?', [BACKUP_LOCK_KEY]);
    }
  } catch {
    console.warn('[drive-backup] backup_lock_release_failed');
  } finally {
    activeBackupLockOwners.delete(owner);
  }
}
