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
  DRIVE_BACKUP_MAX_RETRIES,
  DRIVE_BACKUP_RETRY_DELAYS_MINUTES,
  getDriveBackupMetadata,
  saveDriveBackupMetadata,
  type DriveBackupErrorCategory,
  type DriveBackupMetadata,
} from './driveBackupState';
import { isBackupDue, monthlyBackupPeriod, nextMonthlyBackupDate } from './driveBackupSchedule';
import {
  notifyDriveBackupFailedExhausted,
  notifyDriveBackupStarted,
  notifyDriveBackupStatus,
  notifyDriveBackupSucceeded,
} from './driveBackupNotifications';

const BACKUP_LOCK_KEY = 'drive_backup_runtime_lock';
const BACKUP_LOCK_TTL_MS = 60 * 60 * 1000;
const BACKUP_LOCK_RENEWAL_INTERVAL_MS = Math.floor(BACKUP_LOCK_TTL_MS / 3);
const BACKUP_LOCK_MALFORMED_OWNER = '__malformed_quarantine__';

type PersistedBackupLock = { owner?: unknown; expiresAt?: unknown };

type BackupLockState = 'active' | 'expired' | 'malformed';

function getBackupLockState(lock: PersistedBackupLock, now: number): BackupLockState {
  if (
    typeof lock.owner !== 'string' ||
    lock.owner.length === 0 ||
    typeof lock.expiresAt !== 'number' ||
    !Number.isSafeInteger(lock.expiresAt)
  ) {
    return 'malformed';
  }
  return lock.expiresAt > now ? 'active' : 'expired';
}

function parseBackupLock(value: string): PersistedBackupLock | null {
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed !== null && typeof parsed === 'object' ? (parsed as PersistedBackupLock) : null;
  } catch {
    return null;
  }
}

async function didChangeRows(transactionDb: DbClient): Promise<boolean> {
  const row = await transactionDb.get<{ count: number }>('SELECT changes() AS count');
  return (row?.count ?? 0) > 0;
}

async function quarantineMalformedLock(
  transactionDb: DbClient,
  existingValue: string,
  now: number,
): Promise<boolean> {
  const quarantine = JSON.stringify({
    owner: BACKUP_LOCK_MALFORMED_OWNER,
    expiresAt: now + BACKUP_LOCK_TTL_MS,
  });
  await transactionDb.run('UPDATE app_settings SET value = ? WHERE key = ? AND value = ?', [
    quarantine,
    BACKUP_LOCK_KEY,
    existingValue,
  ]);
  return didChangeRows(transactionDb);
}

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
      const now = Date.now();
      const parsed = parseBackupLock(lock.value);
      const state = parsed ? getBackupLockState(parsed, now) : 'malformed';
      if (state === 'malformed') {
        await quarantineMalformedLock(transactionDb, lock.value, now);
        recovered = await getDriveBackupMetadata();
        return;
      }
      if (state === 'active') {
        recovered = await getDriveBackupMetadata();
        return;
      }
      await transactionDb.run('DELETE FROM app_settings WHERE key = ? AND value = ?', [
        BACKUP_LOCK_KEY,
        lock.value,
      ]);
      if (!(await didChangeRows(transactionDb))) {
        recovered = await getDriveBackupMetadata();
        return;
      }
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

  const uploadController = new AbortController();
  let lockLost = false;
  let renewalInProgress = false;
  let renewalPromise = Promise.resolve();
  const renewLease = async () => {
    if (lockLost) return;
    if (renewalInProgress) {
      await renewalPromise;
      return;
    }
    renewalInProgress = true;
    renewalPromise = renewBackupLock(db, lockOwner)
      .then((renewed) => {
        if (!renewed) throw new DriveBackupLockLostError();
      })
      .catch(() => {
        lockLost = true;
        uploadController.abort();
      })
      .finally(() => {
        renewalInProgress = false;
      });
    await renewalPromise;
  };
  const renewalTimer = setInterval(() => {
    void renewLease();
  }, BACKUP_LOCK_RENEWAL_INTERVAL_MS);
  const assertLockOwned = async () => {
    await renewLease();
    if (lockLost) throw new DriveBackupLockLostError();
  };

  let metadata = initialMetadata;
  let pendingPeriod: string | null = null;

  try {
    metadata = await getDriveBackupMetadata();
    await assertLockOwned();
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
    const activePeriod = pendingPeriod ?? (source === 'automatic' ? monthlyBackupPeriod(now) : null);

    // Do not restart an exhausted automatic retry cycle for the same monthly period.
    if (
      source === 'automatic' &&
      activePeriod !== null &&
      metadata.retriesExhaustedPeriod === activePeriod
    ) {
      return metadata;
    }

    const isFreshPeriod =
      source === 'automatic' &&
      activePeriod !== null &&
      (metadata.pendingPeriod !== activePeriod ||
        (metadata.retriesExhaustedPeriod !== null &&
          metadata.retriesExhaustedPeriod !== activePeriod));
    const currentRetryCount = source === 'automatic' ? (isFreshPeriod ? 0 : metadata.retryCount) : metadata.retryCount;

    metadata = {
      ...metadata,
      status: 'running',
      lastAttemptAt: now.toISOString(),
      lastBackupSource: source,
      lastErrorCategory: null,
      pendingPeriod: activePeriod,
      retryCount: currentRetryCount,
      retryNextAt: source === 'automatic' ? metadata.retryNextAt : null,
      retriesExhaustedPeriod: isFreshPeriod ? null : metadata.retriesExhaustedPeriod,
    };
    await saveDriveBackupMetadata(metadata);
    await assertLockOwned();

    if (source === 'automatic' && currentRetryCount === 0) {
      await notifyDriveBackupStarted(db);
    }

    const payload = await db.withTransaction((transactionDb) => createBackup(transactionDb));
    await assertLockOwned();
    const json = JSON.stringify(payload);
    if (typeof json !== 'string') {
      throw new GoogleApiError('api', 'The generated backup could not be serialized.');
    }
    onProgress?.(0);

    const tokenManager = new GoogleTokenManager(config);
    const drive = new GoogleDriveService(new GoogleApiClient(tokenManager));
    const upload = await drive.uploadBackup(
      json,
      metadata.folderId,
      metadata.fileId,
      (progress) => onProgress?.(progress),
      uploadController.signal,
    );
    await assertLockOwned();
    const successTime = new Date();
    const shouldAdvanceSchedule =
      metadata.automaticBackupEnabled && (backupIsDue || Boolean(metadata.pendingPeriod));
    const success: DriveBackupMetadata = {
      ...metadata,
      folderId: upload.folderId,
      fileId: upload.fileId,
      lastFileSize: upload.fileSize,
      lastSuccessfulAt: successTime.toISOString(),
      lastAttemptAt: successTime.toISOString(),
      lastBackupSource: source,
      nextScheduledAt: shouldAdvanceSchedule
        ? nextMonthlyBackupDate(successTime, metadata.monthlyBackupDay).toISOString()
        : metadata.nextScheduledAt,
      pendingPeriod: null,
      retryCount: 0,
      retryNextAt: null,
      retriesExhaustedPeriod: shouldAdvanceSchedule ? null : metadata.retriesExhaustedPeriod,
      status: 'success',
      lastErrorCategory: null,
      lastNotifiedEvent: null,
    };
    await saveDriveBackupMetadata(success);

    if (source === 'automatic') {
      await notifyDriveBackupSucceeded(db);
    }
    return success;
  } catch (cause) {
    if (lockLost || cause instanceof DriveBackupLockLostError) {
      throw new DriveBackupOperationError(
        'state',
        'The Google Drive backup lock was lost before the backup could finish.',
        true,
      );
    }
    try {
      await assertLockOwned();
    } catch {
      throw new DriveBackupOperationError(
        'state',
        'The Google Drive backup lock was lost before the backup could finish.',
        true,
      );
    }
    const failed = await recordBackupFailure(db, metadata, source, pendingPeriod, cause);
    if (source === 'automatic' && failed.exhausted) {
      await notifyBackupExhaustedOnce(db, failed.metadata, failed.cyclePeriod);
    } else if (source === 'automatic' && !failed.retryScheduled) {
      await notifyBackupFailureOnce(db, failed.metadata, failed.category);
    }
    throw new DriveBackupOperationError(
      failed.category,
      failed.message,
      failed.retryable && !failed.exhausted,
    );
  } finally {
    clearInterval(renewalTimer);
    await renewalPromise;
    await releaseBackupLock(db, lockOwner);
  }
}

class DriveBackupLockLostError extends Error {
  constructor() {
    super('The Google Drive backup lease is no longer owned by this runtime.');
    this.name = 'DriveBackupLockLostError';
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
  retryScheduled: boolean;
  exhausted: boolean;
  cyclePeriod: string;
  metadata: DriveBackupMetadata;
}> {
  const failure = classifyBackupFailure(cause);
  const attemptAt = new Date();
  const cyclePeriod =
    pendingPeriod ?? metadata.pendingPeriod ?? monthlyBackupPeriod(attemptAt);

  let retryScheduled = false;
  let exhausted = false;
  let nextRetryCount = metadata.retryCount;
  let nextRetryAt: string | null = null;
  let nextExhaustedPeriod = metadata.retriesExhaustedPeriod;
  let nextPendingPeriod =
    source === 'automatic' || isBackupDue(metadata.nextScheduledAt, attemptAt)
      ? cyclePeriod
      : metadata.pendingPeriod;
  let nextScheduledAt = metadata.nextScheduledAt;
  let status: DriveBackupMetadata['status'];

  if (failure.category === 'vault_locked') {
    status = 'vault_unlock_required';
  } else if (failure.category === 'authentication') {
    status = 'reconnect_required';
  } else if (source === 'automatic' && failure.retryable) {
    if (metadata.retryCount < DRIVE_BACKUP_MAX_RETRIES) {
      const delayMinutes = DRIVE_BACKUP_RETRY_DELAYS_MINUTES[metadata.retryCount];
      nextRetryCount = metadata.retryCount + 1;
      nextRetryAt = new Date(attemptAt.getTime() + delayMinutes * 60_000).toISOString();
      status = 'pending';
      retryScheduled = true;
    } else {
      status = 'failed';
      exhausted = true;
      nextRetryCount = DRIVE_BACKUP_MAX_RETRIES;
      nextRetryAt = null;
      nextExhaustedPeriod = cyclePeriod;
      nextPendingPeriod = null;
      nextScheduledAt = nextMonthlyBackupDate(
        attemptAt,
        metadata.monthlyBackupDay,
      ).toISOString();
    }
  } else {
    status = 'failed';
  }

  const eventKey = `${pendingPeriod ?? 'manual'}:${failure.category}`;
  const nextMetadata: DriveBackupMetadata = {
    ...metadata,
    status,
    lastAttemptAt: attemptAt.toISOString(),
    lastBackupSource: source,
    lastErrorCategory: failure.category,
    pendingPeriod: nextPendingPeriod,
    nextScheduledAt,
    retryCount: source === 'automatic' ? nextRetryCount : metadata.retryCount,
    retryNextAt: source === 'automatic' ? nextRetryAt : metadata.retryNextAt,
    retriesExhaustedPeriod: nextExhaustedPeriod,
    lastNotifiedEvent:
      metadata.lastNotifiedEvent === eventKey ? eventKey : metadata.lastNotifiedEvent,
  };
  await saveDriveBackupMetadata(nextMetadata);
  return {
    ...failure,
    retryScheduled,
    exhausted,
    cyclePeriod,
    metadata: nextMetadata,
  };
}

async function notifyBackupExhaustedOnce(
  db: DbClient,
  metadata: DriveBackupMetadata,
  cyclePeriod: string,
): Promise<void> {
  const eventKey = `${cyclePeriod}:exhausted`;
  if (metadata.lastNotifiedEvent === eventKey) return;
  await notifyDriveBackupFailedExhausted(db);
  await saveDriveBackupMetadata({ ...metadata, lastNotifiedEvent: eventKey });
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
      const parsed = parseBackupLock(lock.value);
      const state = parsed ? getBackupLockState(parsed, now) : 'malformed';
      if (state === 'malformed') {
        await quarantineMalformedLock(transactionDb, lock.value, now);
        return;
      }
      if (state === 'active') return;
      await transactionDb.run('UPDATE app_settings SET value = ? WHERE key = ? AND value = ?', [
        JSON.stringify({ owner, expiresAt: now + BACKUP_LOCK_TTL_MS }),
        BACKUP_LOCK_KEY,
        lock.value,
      ]);
      acquired = await didChangeRows(transactionDb);
      return;
    }
    await transactionDb.run(
      `INSERT INTO app_settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO NOTHING`,
      [BACKUP_LOCK_KEY, JSON.stringify({ owner, expiresAt: now + BACKUP_LOCK_TTL_MS })],
    );
    const inserted = await transactionDb.get<{ value: string }>(
      'SELECT value FROM app_settings WHERE key = ?',
      [BACKUP_LOCK_KEY],
    );
    if (inserted) {
      const parsed = parseBackupLock(inserted.value);
      acquired = parsed?.owner === owner;
    }
  });
  return acquired;
}

async function renewBackupLock(db: DbClient, owner: string): Promise<boolean> {
  let renewed = false;
  await db.withExclusiveTransaction(async (transactionDb) => {
    const lock = await transactionDb.get<{ value: string }>(
      'SELECT value FROM app_settings WHERE key = ?',
      [BACKUP_LOCK_KEY],
    );
    if (!lock) return;
    const parsed = parseBackupLock(lock.value);
    const now = Date.now();
    if (!parsed || parsed.owner !== owner || getBackupLockState(parsed, now) !== 'active') {
      return;
    }
    if (typeof parsed.expiresAt !== 'number') return;
    const expiresAt = Math.max(now + BACKUP_LOCK_TTL_MS, parsed.expiresAt + 1);
    if (!Number.isSafeInteger(expiresAt)) return;
    await transactionDb.run('UPDATE app_settings SET value = ? WHERE key = ? AND value = ?', [
      JSON.stringify({ owner, expiresAt }),
      BACKUP_LOCK_KEY,
      lock.value,
    ]);
    renewed = await didChangeRows(transactionDb);
  });
  return renewed;
}

async function releaseBackupLock(db: DbClient, owner: string): Promise<void> {
  try {
    await db.withExclusiveTransaction(async (transactionDb) => {
      const lock = await transactionDb.get<{ value: string }>(
        'SELECT value FROM app_settings WHERE key = ?',
        [BACKUP_LOCK_KEY],
      );
      if (!lock) return;
      const parsed = parseBackupLock(lock.value);
      if (parsed?.owner !== owner) return;
      await transactionDb.run('DELETE FROM app_settings WHERE key = ? AND value = ?', [
        BACKUP_LOCK_KEY,
        lock.value,
      ]);
    });
  } catch {
    console.warn('[drive-backup] backup_lock_release_failed');
  }
}
