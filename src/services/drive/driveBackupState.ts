import * as SecureStore from 'expo-secure-store';

export type DriveBackupStatus =
  | 'idle'
  | 'scheduled'
  | 'running'
  | 'completed'
  | 'failed'
  | 'account_unavailable';

export type DriveBackupErrorCategory =
  | 'authentication'
  | 'permission'
  | 'quota'
  | 'storage'
  | 'rate_limit'
  | 'network'
  | 'server'
  | 'api'
  | 'backup'
  | 'scheduler'
  | 'configuration'
  | 'state';

export type GoogleDriveAccount = {
  id: string;
  email: string;
};

/**
 * Maximum 3 actual backup attempts per monthly cycle:
 * - Attempt 1: initial execution
 * - Attempt 2: retry after 1 minute
 * - Attempt 3: final retry after 2 minutes
 */
export const DRIVE_BACKUP_MAX_ATTEMPTS = 3;
export const DRIVE_BACKUP_RETRY_DELAYS_MINUTES = [1, 2] as const;

export type DriveBackupSource = 'manual' | 'automatic';

export type DriveBackupMetadata = {
  account: GoogleDriveAccount | null;
  folderId: string | null;
  /** Latest manual backup Drive file ID (khisafe-backup.json). */
  fileId: string | null;
  /** Current verified automatic backup Drive file ID (khisafe-auto-backup.json). */
  autoFileId: string | null;
  automaticBackupEnabled: boolean;
  lastSuccessfulAt: string | null;
  lastAutoSuccessfulAt: string | null;
  lastAttemptAt: string | null;
  lastBackupSource: DriveBackupSource | null;
  nextScheduledAt: string | null;
  /** Current monthly cycle key (YYYY-MM local time) for attempt accounting. */
  cyclePeriod: string | null;
  /** Number of actual backup attempts consumed in cyclePeriod (0..3). */
  attemptCount: number;
  retryNextAt: string | null;
  /** Set to YYYY-MM once all 3 attempts fail for that monthly cycle. */
  exhaustedPeriod: string | null;
  status: DriveBackupStatus;
  lastErrorCategory: DriveBackupErrorCategory | null;
  lastFileSize: number | null;
};

const METADATA_KEY = 'google_drive_backup_metadata';

export const DEFAULT_DRIVE_BACKUP_METADATA: DriveBackupMetadata = {
  account: null,
  folderId: null,
  fileId: null,
  autoFileId: null,
  automaticBackupEnabled: false,
  lastSuccessfulAt: null,
  lastAutoSuccessfulAt: null,
  lastAttemptAt: null,
  lastBackupSource: null,
  nextScheduledAt: null,
  cyclePeriod: null,
  attemptCount: 0,
  retryNextAt: null,
  exhaustedPeriod: null,
  status: 'idle',
  lastErrorCategory: null,
  lastFileSize: null,
};

export class DriveBackupStateError extends Error {
  constructor() {
    super(
      'Google Drive backup settings could not be read. Reopen Settings or reconnect Google Drive.',
    );
    this.name = 'DriveBackupStateError';
  }
}

export async function getDriveBackupMetadata(): Promise<DriveBackupMetadata> {
  const raw = await SecureStore.getItemAsync(METADATA_KEY);
  if (raw === null) return { ...DEFAULT_DRIVE_BACKUP_METADATA };

  try {
    const value = JSON.parse(raw) as Partial<DriveBackupMetadata>;
    if (typeof value.automaticBackupEnabled !== 'boolean' || !isDriveBackupStatus(value.status)) {
      throw new Error('Invalid persisted backup metadata');
    }
    return {
      account: isGoogleDriveAccount(value.account) ? value.account : null,
      folderId: nullableString(value.folderId),
      fileId: nullableString(value.fileId),
      autoFileId: nullableString(value.autoFileId),
      automaticBackupEnabled: value.automaticBackupEnabled,
      lastSuccessfulAt: nullableString(value.lastSuccessfulAt),
      lastAutoSuccessfulAt: nullableString(value.lastAutoSuccessfulAt),
      lastAttemptAt: nullableString(value.lastAttemptAt),
      lastBackupSource: isDriveBackupSource(value.lastBackupSource) ? value.lastBackupSource : null,
      nextScheduledAt: nullableString(value.nextScheduledAt),
      cyclePeriod: nullableString(value.cyclePeriod),
      attemptCount: normalizeAttemptCount(value.attemptCount),
      retryNextAt: nullableString(value.retryNextAt),
      exhaustedPeriod: nullableString(value.exhaustedPeriod),
      status: value.status,
      lastErrorCategory: isDriveBackupErrorCategory(value.lastErrorCategory)
        ? value.lastErrorCategory
        : null,
      lastFileSize: typeof value.lastFileSize === 'number' ? value.lastFileSize : null,
    };
  } catch {
    throw new DriveBackupStateError();
  }
}

export async function saveDriveBackupMetadata(metadata: DriveBackupMetadata): Promise<void> {
  await SecureStore.setItemAsync(METADATA_KEY, JSON.stringify(metadata));
}

export async function clearDriveBackupMetadata(): Promise<void> {
  await SecureStore.deleteItemAsync(METADATA_KEY);
}

function isGoogleDriveAccount(value: unknown): value is GoogleDriveAccount {
  if (!value || typeof value !== 'object') return false;
  const account = value as Partial<GoogleDriveAccount>;
  return typeof account.id === 'string' && typeof account.email === 'string';
}

function isDriveBackupStatus(value: unknown): value is DriveBackupStatus {
  return (
    value === 'idle' ||
    value === 'scheduled' ||
    value === 'running' ||
    value === 'completed' ||
    value === 'failed' ||
    value === 'account_unavailable'
  );
}

function isDriveBackupErrorCategory(value: unknown): value is DriveBackupErrorCategory {
  return (
    value === 'authentication' ||
    value === 'permission' ||
    value === 'quota' ||
    value === 'storage' ||
    value === 'rate_limit' ||
    value === 'network' ||
    value === 'server' ||
    value === 'api' ||
    value === 'backup' ||
    value === 'scheduler' ||
    value === 'configuration' ||
    value === 'state'
  );
}

function nullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function isDriveBackupSource(value: unknown): value is DriveBackupSource {
  return value === 'manual' || value === 'automatic';
}

function normalizeAttemptCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return 0;
  return Math.min(value, DRIVE_BACKUP_MAX_ATTEMPTS);
}
