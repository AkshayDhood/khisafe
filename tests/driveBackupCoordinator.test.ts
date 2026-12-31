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
import {
  BackupRequiresVaultUnlockError,
  createBackup,
  type BackupPayload,
} from '../src/services/backup/backup';
import { notifyDriveBackupStatus } from '../src/services/drive/driveBackupNotifications';
import { GoogleDriveService } from '../src/services/drive/googleDriveService';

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
  notifyDriveBackupStarted: jest.fn(),
  notifyDriveBackupSucceeded: jest.fn(),
  notifyDriveBackupFailedExhausted: jest.fn(),
}));

const config = {
  appEnv: 'development',
  androidClientId: '123456789-dev.apps.googleusercontent.com',
  webClientId: null,
};

function createDatabase(initialLock: string | null = null): DbClient {
  let lockValue = initialLock;
  let lastChanges = 0;
  let exclusiveTail = Promise.resolve();
  const transaction = {
    get: async <T>(query: string) => {
      if (query.includes('changes()')) return { count: lastChanges } as T;
      return lockValue === null ? undefined : ({ value: lockValue } as T);
    },
    run: async (query: string, params?: unknown[]) => {
      lastChanges = 0;
      if (query.includes('INSERT INTO app_settings')) {
        if (query.includes('DO NOTHING') && lockValue !== null) return;
        lockValue = String(params?.[1]);
        lastChanges = 1;
        return;
      }
      if (
        query.includes('UPDATE app_settings') &&
        (params?.[2] === undefined || lockValue === params[2])
      ) {
        lockValue = String(params?.[0]);
        lastChanges = 1;
        return;
      }
      if (
        query.includes('DELETE FROM app_settings') &&
        (params?.[1] === undefined || params[1] === lockValue)
      ) {
        if (lockValue !== null) {
          lockValue = null;
          lastChanges = 1;
        }
      }
    },
  };

  const db = {
    ...transaction,
    withExclusiveTransaction: async <T>(callback: (client: DbClient) => Promise<T>) => {
      const previous = exclusiveTail;
      let release!: () => void;
      exclusiveTail = new Promise<void>((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        return await callback(db as unknown as DbClient);
      } finally {
        release();
      }
    },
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
    expect(
      await db.get('SELECT value FROM app_settings WHERE key = ?', ['drive_backup_runtime_lock']),
    ).toBeUndefined();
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

  it('recovers a terminated scheduled backup after its persisted lease expires', async () => {
    await saveDriveBackupMetadata({
      ...(await getDriveBackupMetadata()),
      status: 'running',
      pendingPeriod: '2026-04',
    });

    const db = createDatabase(
      JSON.stringify({ owner: 'expired-process', expiresAt: Date.now() - 1 }),
    );
    const recovered = await recoverAbandonedDriveBackup(db);

    expect(recovered.status).toBe('pending');
    expect(recovered.pendingPeriod).toBe('2026-04');
    expect(recovered.lastErrorCategory).toBe('network');
    expect(
      await db.get('SELECT value FROM app_settings WHERE key = ?', ['drive_backup_runtime_lock']),
    ).toBeUndefined();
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

    const db = createDatabase(previousProcessLease);
    const recovered = await recoverAbandonedDriveBackup(db);

    expect(recovered.status).toBe('running');
    expect(recovered.pendingPeriod).toBe('2026-04');
    expect(
      await db.get<{ value: string }>('SELECT value FROM app_settings WHERE key = ?', [
        'drive_backup_runtime_lock',
      ]),
    ).toEqual({ value: previousProcessLease });
  });

  it('quarantines malformed persisted lock records and recovers them once the grace period expires', async () => {
    await saveDriveBackupMetadata({
      ...(await getDriveBackupMetadata()),
      status: 'running',
      pendingPeriod: '2026-04',
    });
    const db = createDatabase('{not-json');

    const first = await recoverAbandonedDriveBackup(db);
    expect(first.status).toBe('running');
    expect(first.pendingPeriod).toBe('2026-04');
    const quarantined = await db.get<{ value: string }>(
      'SELECT value FROM app_settings WHERE key = ?',
      ['drive_backup_runtime_lock'],
    );
    expect(quarantined?.value).toContain('__malformed_quarantine__');

    const parsedQuarantine = JSON.parse(quarantined!.value) as {
      owner: string;
      expiresAt: number;
    };
    await db.run('UPDATE app_settings SET value = ? WHERE key = ?', [
      JSON.stringify({ ...parsedQuarantine, expiresAt: Date.now() - 1 }),
      'drive_backup_runtime_lock',
    ]);

    const recovered = await recoverAbandonedDriveBackup(db);
    expect(recovered.status).toBe('pending');
    expect(
      await db.get('SELECT value FROM app_settings WHERE key = ?', ['drive_backup_runtime_lock']),
    ).toBeUndefined();
  });

  it('quarantines persisted locks with malformed lease expiries without stealing immediately', async () => {
    await saveDriveBackupMetadata({
      ...(await getDriveBackupMetadata()),
      status: 'running',
      pendingPeriod: '2026-04',
    });
    const db = createDatabase('{"owner":"malformed-expiry","expiresAt":1e999}');

    const recovered = await recoverAbandonedDriveBackup(db);

    expect(recovered.status).toBe('running');
    const quarantined = await db.get<{ value: string }>(
      'SELECT value FROM app_settings WHERE key = ?',
      ['drive_backup_runtime_lock'],
    );
    expect(quarantined?.value).toContain('__malformed_quarantine__');
  });

  it('serializes concurrent recovery attempts for an expired lock', async () => {
    await saveDriveBackupMetadata({
      ...(await getDriveBackupMetadata()),
      status: 'running',
      pendingPeriod: '2026-04',
    });
    const db = createDatabase(
      JSON.stringify({ owner: 'expired-process', expiresAt: Date.now() - 1 }),
    );

    const recovered = await Promise.all([
      recoverAbandonedDriveBackup(db),
      recoverAbandonedDriveBackup(db),
    ]);

    expect(recovered.map((metadata) => metadata.status)).toEqual(['pending', 'pending']);
    expect(
      await db.get('SELECT value FROM app_settings WHERE key = ?', ['drive_backup_runtime_lock']),
    ).toBeUndefined();
  });

  it('serializes recovery against acquisition of an expired lock', async () => {
    await saveDriveBackupMetadata({
      ...(await getDriveBackupMetadata()),
      status: 'running',
      pendingPeriod: '2026-04',
    });
    const db = createDatabase(
      JSON.stringify({ owner: 'expired-process', expiresAt: Date.now() - 1 }),
    );
    jest.mocked(createBackup).mockRejectedValue(new BackupRequiresVaultUnlockError());

    const [recovered, backup] = await Promise.all([
      recoverAbandonedDriveBackup(db),
      executeDriveBackup(db, config, 'automatic').catch((cause) => cause),
    ]);

    expect(recovered).toBeDefined();
    expect(backup).toBeInstanceOf(DriveBackupOperationError);
    expect(
      await db.get('SELECT value FROM app_settings WHERE key = ?', ['drive_backup_runtime_lock']),
    ).toBeUndefined();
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

  it('renews an active lease through a backup longer than its original duration', async () => {
    jest.useFakeTimers();
    let started!: () => void;
    const createStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const control: { rejectBackup?: (cause: unknown) => void } = {};
    jest.mocked(createBackup).mockImplementation(
      () =>
        new Promise((_, reject) => {
          control.rejectBackup = reject;
          started();
        }),
    );
    const db = createDatabase();

    try {
      const inProgress = executeDriveBackup(db, config, 'automatic');
      await createStarted;
      await jest.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);

      const currentLock = await db.get<{ value: string }>(
        'SELECT value FROM app_settings WHERE key = ?',
        ['drive_backup_runtime_lock'],
      );
      expect(JSON.parse(currentLock!.value).expiresAt).toBeGreaterThan(Date.now());
      await expect(executeDriveBackup(db, config, 'automatic')).rejects.toBeInstanceOf(
        DriveBackupBusyError,
      );

      control.rejectBackup?.(new BackupRequiresVaultUnlockError());
      await expect(inProgress).rejects.toMatchObject({ category: 'vault_locked' });
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not renew or release a replacement owner lock after ownership is lost', async () => {
    jest.useFakeTimers();
    let started!: () => void;
    const createStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const control: { rejectBackup?: (cause: unknown) => void } = {};
    jest.mocked(createBackup).mockImplementation(
      () =>
        new Promise((_, reject) => {
          control.rejectBackup = reject;
          started();
        }),
    );
    const db = createDatabase();
    const replacementLock = JSON.stringify({
      owner: 'replacement-runtime',
      expiresAt: Date.now() + 60 * 60 * 1000,
    });

    try {
      const inProgress = executeDriveBackup(db, config, 'automatic');
      await createStarted;
      await db.run(
        'INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        ['drive_backup_runtime_lock', replacementLock],
      );
      await jest.advanceTimersByTimeAsync(20 * 60 * 1000);
      control.rejectBackup?.(new BackupRequiresVaultUnlockError());

      await expect(inProgress).rejects.toMatchObject({ category: 'state' });
      expect(
        await db.get<{ value: string }>('SELECT value FROM app_settings WHERE key = ?', [
          'drive_backup_runtime_lock',
        ]),
      ).toEqual({ value: replacementLock });
    } finally {
      jest.useRealTimers();
    }
  });

  it('aborts an in-flight upload and preserves a replacement lock after ownership is lost', async () => {
    jest.useFakeTimers();
    let uploadStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      uploadStarted = resolve;
    });
    let uploadSignal: AbortSignal | undefined;
    const uploadSpy = jest.spyOn(GoogleDriveService.prototype, 'uploadBackup').mockImplementation(
      (_content, _folderId, _fileId, _onProgress, signal) =>
        new Promise((_, reject) => {
          uploadSignal = signal;
          signal?.addEventListener(
            'abort',
            () => reject(new Error('Upload aborted after lock ownership changed.')),
            { once: true },
          );
          uploadStarted();
        }),
    );
    const payload: BackupPayload = {
      format: 'khisafe-backup',
      version: 3,
      schemaVersion: 1,
      exportedAt: '2026-12-10T00:00:00.000Z',
      data: {
        accounts: [],
        categories: [],
        loans: [],
        transactions: [],
        loan_repayments: [],
        monthly_budgets: [],
        recurring_transactions: [],
        app_settings: [],
      },
    };
    jest.mocked(createBackup).mockResolvedValue(payload);
    const db = createDatabase();
    const replacementLock = JSON.stringify({
      owner: 'replacement-during-upload',
      expiresAt: Date.now() + 60 * 60 * 1000,
    });

    try {
      const inProgress = executeDriveBackup(db, config, 'manual');
      const rejection = expect(inProgress).rejects.toMatchObject({ category: 'state' });
      await started;
      await db.run(
        'INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        ['drive_backup_runtime_lock', replacementLock],
      );
      await jest.advanceTimersByTimeAsync(20 * 60 * 1000);

      expect(uploadSignal?.aborted).toBe(true);
      await rejection;
      expect(
        await db.get<{ value: string }>('SELECT value FROM app_settings WHERE key = ?', [
          'drive_backup_runtime_lock',
        ]),
      ).toEqual({ value: replacementLock });
    } finally {
      uploadSpy.mockRestore();
      jest.useRealTimers();
    }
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
