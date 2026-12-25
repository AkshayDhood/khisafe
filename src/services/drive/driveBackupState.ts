import * as SecureStore from 'expo-secure-store';

export type DriveBackupStatus =
  | 'idle'
  | 'running'
  | 'success'
  | 'pending'
  | 'vault_unlock_required'
  | 'reconnect_required'
  | 'failed';

export type DriveBackupErrorCategory =
  | 'authentication'
  | 'permission'
  | 'quota'
  | 'storage'
  | 'rate_limit'
  | 'network'
  | 'server'
  | 'api'
  | 'vault_locked'
  | 'backup'
  | 'scheduler'
  | 'configuration'
  | 'state';

export type GoogleDriveAccount = {
  id: string;
  email: string;
};

export const DRIVE_BACKUP_RETRY_DELAYS_MINUTES = [1, 2, 3] as const;
export const DRIVE_BACKUP_MAX_RETRIES = DRIVE_BACKUP_RETRY_DELAYS_MINUTES.length;

export type DriveBackupSource = 'manual' | 'automatic';

export type DriveBackupMetadata = {
  account: GoogleDriveAccount | null;
  folderId: string | null;
  fileId: string | null;
  automaticBackupEnabled: boolean;
  monthlyBackupDay: 1;
  lastSuccessfulAt: string | null;
  lastAttemptAt: string | null;
  lastBackupSource: DriveBackupSource | null;
  nextScheduledAt: string | null;
  pendingPeriod: string | null;
  retryCount: number;
  retryNextAt: string | null;
  retriesExhaustedPeriod: string | null;
  status: DriveBackupStatus;
  lastErrorCategory: DriveBackupErrorCategory | null;
  lastFileSize: number | null;
  lastNotifiedEvent: string | null;
};

const METADATA_KEY = 'google_drive_backup_metadata';

export const DEFAULT_DRIVE_BACKUP_METADATA: DriveBackupMetadata = {
  account: null,
  folderId: null,
  fileId: null,
  automaticBackupEnabled: false,
  monthlyBackupDay: 1,
  lastSuccessfulAt: null,
  lastAttemptAt: null,
  lastBackupSource: null,
  nextScheduledAt: null,
  pendingPeriod: null,
  retryCount: 0,
  retryNextAt: null,
  retriesExhaustedPeriod: null,
  status: 'idle',
  lastErrorCategory: null,
  lastFileSize: null,
  lastNotifiedEvent: null,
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
    if (
      typeof value.automaticBackupEnabled !== 'boolean' ||
      typeof value.monthlyBackupDay !== 'number' ||
      !isDriveBackupStatus(value.status)
    ) {
      throw new Error('Invalid persisted backup metadata');
    }
    return {
      ...DEFAULT_DRIVE_BACKUP_METADATA,
      ...value,
      account: isGoogleDriveAccount(value.account) ? value.account : null,
      folderId: typeof value.folderId === 'string' ? value.folderId : null,
      fileId: typeof value.fileId === 'string' ? value.fileId : null,
      lastSuccessfulAt: nullableString(value.lastSuccessfulAt),
      lastAttemptAt: nullableString(value.lastAttemptAt),
      lastBackupSource: isDriveBackupSource(value.lastBackupSource) ? value.lastBackupSource : null,
      nextScheduledAt: nullableString(value.nextScheduledAt),
      pendingPeriod: nullableString(value.pendingPeriod),
      retryCount: normalizeRetryCount(value.retryCount),
      retryNextAt: nullableString(value.retryNextAt),
      retriesExhaustedPeriod: nullableString(value.retriesExhaustedPeriod),
      lastErrorCategory: isDriveBackupErrorCategory(value.lastErrorCategory)
        ? value.lastErrorCategory
        : null,
      lastFileSize: typeof value.lastFileSize === 'number' ? value.lastFileSize : null,
      lastNotifiedEvent: nullableString(value.lastNotifiedEvent),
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
    value === 'running' ||
    value === 'success' ||
    value === 'pending' ||
    value === 'vault_unlock_required' ||
    value === 'reconnect_required' ||
    value === 'failed'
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
    value === 'vault_locked' ||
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

function normalizeRetryCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) return 0;
  return Math.min(value, DRIVE_BACKUP_MAX_RETRIES);
}
