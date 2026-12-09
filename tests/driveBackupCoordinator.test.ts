import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { DbClient } from '../src/core/database/connection/adapter';
import { GoogleApiError } from '../src/core/google/googleApiClient';
import {
  DEFAULT_DRIVE_BACKUP_METADATA,
  getDriveBackupMetadata,
  saveDriveBackupMetadata,
} from '../src/services/drive/driveBackupState';
import {
  DriveBackupBusyError,
  DriveBackupOperationError,
  executeDriveBackup,
  recoverAbandonedDriveBackup,
} from '../src/services/drive/driveBackupCoordinator';
import { clearMockSecureStore } from './mocks/expoSecureStore';
import { BackupRequiresVaultUnlockError, createBackup } from '../src/services/backup/backup';
import { notifyDriveBackupStatus } from '../src/services/drive/driveBackupNotifications';

jest.mock('../src/services/backup/backup', () => {
  class MockBackupRequiresVaultUnlockError extends Error {
    constructor() {
      super('Vault is locked. Unlock your Vault before creating a full backup.');
      this.name = 'BackupRequiresVaultUnlockError';
    }
  }
  return {
    createBackup: jest.fn(),
    BackupRequiresVaultUnlockError: MockBackupRequiresVaultUnlockError,
  };
});

jest.mock('../src/services/drive/driveBackupNotifications', () => ({
  notifyDriveBackupStatus: jest.fn(),
}));

const config = {
  appEnv: 'development',
  androidClientId: '123456789-dev.apps.googleusercontent.com',
  webClientId: null,
};

function createDatabase(initialLock: string | null = null): DbClient {
  let lockValue = initialLock;
  const transaction = {
    get: async <T>() => (lockValue === null ? undefined : ({ value: lockValue } as T)),
    run: async (query: string, params?: unknown[]) => {
      if (query.includes('INSERT INTO app_settings')) lockValue = String(params?.[1]);
      if (query.includes('DELETE FROM app_settings')) lockValue = null;
      return { changes: 1 };
    },
  };

  const db = {
    ...transaction,
    withExclusiveTransaction: async <T>(callback: (client: DbClient) => Promise<T>) =>
      callback(db as unknown as DbClient),
    withTransaction: async <T>(callback: (client: DbClient) => Promise<T>) =>
      callback(db as unknown as DbClient),
  };
  return db as unknown as DbClient;
}

describe('Google Drive backup coordination', () => {
  beforeEach(async () => {
    clearMockSecureStore();
    jest.mocked(createBackup).mockReset();
    jest.mocked(notifyDriveBackupStatus).mockClear();
    await saveDriveBackupMetadata({
      ...DEFAULT_DRIVE_BACKUP_METADATA,
      account: { id: 'google-user', email: 'user@example.com' },
      automaticBackupEnabled: true,
      nextScheduledAt: '2000-01-01T03:00:00.000Z',
    });
  });

  it('keeps scheduled backup pending when Vault authentication is unavailable', async () => {
    jest.mocked(createBackup).mockRejectedValue(new BackupRequiresVaultUnlockError());
    const db = createDatabase();

    await expect(executeDriveBackup(db, config, 'automatic')).rejects.toMatchObject({
      category: 'vault_locked',
      retryable: false,
    } satisfies Partial<DriveBackupOperationError>);

    const pending = await getDriveBackupMetadata();
    expect(pending.status).toBe('vault_unlock_required');
    expect(pending.pendingPeriod).toBe('2000-01');
    expect(pending.lastSuccessfulAt).toBeNull();
  });

  it('does not repeat the notification for the same locked monthly backup', async () => {
    jest.mocked(createBackup).mockRejectedValue(new BackupRequiresVaultUnlockError());
    const db = createDatabase();

    await expect(executeDriveBackup(db, config, 'automatic')).rejects.toBeInstanceOf(
      DriveBackupOperationError,
    );
    await expect(executeDriveBackup(db, config, 'automatic')).rejects.toBeInstanceOf(
      DriveBackupOperationError,
    );

    expect(notifyDriveBackupStatus).toHaveBeenCalledTimes(1);
  });

  it('recovers a terminated scheduled backup to pending after its lease expires', async () => {
    await saveDriveBackupMetadata({
      ...(await getDriveBackupMetadata()),
      status: 'running',
      pendingPeriod: '2026-04',
    });

    const recovered = await recoverAbandonedDriveBackup(createDatabase());

    expect(recovered.status).toBe('pending');
    expect(recovered.pendingPeriod).toBe('2026-04');
    expect(recovered.lastErrorCategory).toBe('network');
  });

  it('leaves a still-active backup lease untouched during recovery', async () => {
    await saveDriveBackupMetadata({
      ...(await getDriveBackupMetadata()),
      status: 'running',
      pendingPeriod: '2026-04',
    });
    const previousProcessLease = JSON.stringify({
      owner: 'previous-process',
      expiresAt: Date.now() + 60_000,
    });

    const recovered = await recoverAbandonedDriveBackup(createDatabase(previousProcessLease));

    expect(recovered.status).toBe('pending');
    expect(recovered.pendingPeriod).toBe('2026-04');
  });

  it('prevents concurrent backups and preserves the active runtime lease during recovery', async () => {
    const control: { rejectBackup?: (cause: unknown) => void } = {};
    jest.mocked(createBackup).mockImplementation(
      () =>
        new Promise((_, reject) => {
          control.rejectBackup = reject;
        }),
    );
    const db = createDatabase();
    const inProgress = executeDriveBackup(db, config, 'automatic');
    while (!control.rejectBackup) await new Promise((resolve) => setTimeout(resolve, 0));

    await expect(executeDriveBackup(db, config, 'automatic')).rejects.toBeInstanceOf(
      DriveBackupBusyError,
    );
    expect((await recoverAbandonedDriveBackup(db)).status).toBe('running');

    control.rejectBackup?.(new BackupRequiresVaultUnlockError());
    await expect(inProgress).rejects.toMatchObject({ category: 'vault_locked' });
  });

  it('retains a missed monthly period for retry after a transient network failure', async () => {
    await saveDriveBackupMetadata({
      ...(await getDriveBackupMetadata()),
      nextScheduledAt: '2020-01-01T03:00:00.000Z',
    });
    jest
      .mocked(createBackup)
      .mockRejectedValue(new GoogleApiError('network', 'Network interruption', undefined, true));

    await expect(executeDriveBackup(createDatabase(), config, 'automatic')).rejects.toMatchObject({
      category: 'network',
      retryable: true,
    });

    const pending = await getDriveBackupMetadata();
    expect(pending.status).toBe('pending');
    expect(pending.pendingPeriod).toBe('2020-01');
    expect(pending.nextScheduledAt).toBe('2020-01-01T03:00:00.000Z');
  });
});
