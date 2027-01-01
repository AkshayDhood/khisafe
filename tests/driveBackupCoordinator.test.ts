import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import * as SecureStore from 'expo-secure-store';
import type { DbClient } from '../src/core/database/connection/adapter';
import { GoogleApiError } from '../src/core/google/googleApiClient';
import { GoogleReauthorizationRequiredError } from '../src/core/google/googleTokenManager';
import {
  DEFAULT_DRIVE_BACKUP_METADATA,
  getDriveBackupMetadata,
  saveDriveBackupMetadata,
} from '../src/services/drive/driveBackupState';
import {
  disableAutoBackupForAuthUnavailable,
  DriveBackupBusyError,
  DriveBackupOperationError,
  executeDriveBackup,
} from '../src/services/drive/driveBackupCoordinator';
import {
  notifyAutoBackupAccountDisconnected,
  notifyAutoBackupCompleted,
  notifyAutoBackupFailed,
  notifyAutoBackupRunning,
} from '../src/services/drive/driveBackupNotifications';
import { GoogleDriveService } from '../src/services/drive/googleDriveService';
import { createBackup, type BackupPayload } from '../src/services/backup/backup';
import { clearMockSecureStore } from './mocks/expoSecureStore';

jest.mock('../src/services/backup/backup', () => ({
  createBackup: jest.fn(),
}));

jest.mock('../src/services/drive/driveBackupNotifications', () => ({
  notifyAutoBackupRunning: jest.fn(async () => undefined),
  notifyAutoBackupCompleted: jest.fn(async () => undefined),
  notifyAutoBackupFailed: jest.fn(async () => undefined),
  notifyAutoBackupAccountDisconnected: jest.fn(async () => undefined),
}));

const config = {
  appEnv: 'development',
  androidClientId: '123456789-dev.apps.googleusercontent.com',
  webClientId: null,
};

const samplePayload: BackupPayload = {
  format: 'khisafe-backup',
  version: 1,
  schemaVersion: 1,
  exportedAt: '2026-04-01T03:00:00.000Z',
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

function createDatabase(initialLock: string | null = null): DbClient {
  let lockValue = initialLock;
  let lastChanges = 0;
  let exclusiveTail = Promise.resolve();
  const db = {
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
      } else if (query.includes('UPDATE app_settings')) {
        if (params?.[2] === undefined || lockValue === params[2]) {
          lockValue = String(params?.[0]);
          lastChanges = 1;
        }
      } else if (query.includes('DELETE FROM app_settings')) {
        if (lockValue !== null && (params?.[1] === undefined || params[1] === lockValue)) {
          lockValue = null;
          lastChanges = 1;
        }
      }
    },
    withExclusiveTransaction: async <T>(cb: (client: DbClient) => Promise<T>) => {
      const prev = exclusiveTail;
      let release!: () => void;
      exclusiveTail = new Promise<void>((resolve) => {
        release = resolve;
      });
      await prev;
      try {
        return await cb(db as unknown as DbClient);
      } finally {
        release();
      }
    },
    withTransaction: async <T>(cb: (client: DbClient) => Promise<T>) =>
      cb(db as unknown as DbClient),
  };
  return db as unknown as DbClient;
}

describe('Google Drive automatic & manual backup coordinator', () => {
  beforeEach(async () => {
    clearMockSecureStore();
    jest.clearAllMocks();
    await SecureStore.setItemAsync(
      'google_account_identity',
      JSON.stringify({ id: 'google-user', email: 'user@example.com' }),
    );
    await saveDriveBackupMetadata({
      ...DEFAULT_DRIVE_BACKUP_METADATA,
      account: { id: 'google-user', email: 'user@example.com' },
      automaticBackupEnabled: true,
      nextScheduledAt: '2026-04-01T03:00:00.000Z',
    });
    jest.mocked(createBackup).mockResolvedValue(samplePayload);
  });

  it('uploads automatic backup, promotes autoFileId BEFORE deleting previous, and notifies', async () => {
    const order: string[] = [];
    const uploadSpy = jest
      .spyOn(GoogleDriveService.prototype, 'uploadAutomaticBackup')
      .mockImplementation(async () => {
        order.push('upload');
        return { folderId: 'folder-1', fileId: 'auto-new', fileSize: 123 };
      });
    const cleanupSpy = jest
      .spyOn(GoogleDriveService.prototype, 'cleanupPreviousAutomaticBackups')
      .mockImplementation(async () => {
        const persisted = await getDriveBackupMetadata();
        expect(persisted.autoFileId).toBe('auto-new');
        order.push('cleanup');
      });

    try {
      const result = await executeDriveBackup(createDatabase(), config, 'automatic');
      expect(result.autoFileId).toBe('auto-new');
      expect(result.status).toBe('completed');
      expect(result.attemptCount).toBe(0);
      expect(order).toEqual(['upload', 'cleanup']);
      expect(notifyAutoBackupRunning).toHaveBeenCalledTimes(1);
      expect(notifyAutoBackupCompleted).toHaveBeenCalledTimes(1);
    } finally {
      uploadSpy.mockRestore();
      cleanupSpy.mockRestore();
    }
  });

  it('does NOT consume a retry attempt on network errors', async () => {
    const uploadSpy = jest
      .spyOn(GoogleDriveService.prototype, 'uploadAutomaticBackup')
      .mockRejectedValue(new GoogleApiError('network', 'Offline', undefined, true));

    try {
      await expect(executeDriveBackup(createDatabase(), config, 'automatic')).rejects.toMatchObject(
        {
          category: 'network',
          disposition: 'wait_network',
        } satisfies Partial<DriveBackupOperationError>,
      );
      const state = await getDriveBackupMetadata();
      expect(state.attemptCount).toBe(0);
      expect(state.status).toBe('scheduled');
      expect(notifyAutoBackupFailed).not.toHaveBeenCalled();
    } finally {
      uploadSpy.mockRestore();
    }
  });

  it('enforces the 3-attempt limit (retry_1m, retry_2m, exhausted) and notifies on 3rd failure', async () => {
    const uploadSpy = jest
      .spyOn(GoogleDriveService.prototype, 'uploadAutomaticBackup')
      .mockRejectedValue(new GoogleApiError('server', 'Drive 500', 500, true));

    try {
      const db = createDatabase();
      await expect(executeDriveBackup(db, config, 'automatic')).rejects.toMatchObject({
        disposition: 'retry_1m',
      });
      expect((await getDriveBackupMetadata()).attemptCount).toBe(1);

      await expect(executeDriveBackup(db, config, 'automatic')).rejects.toMatchObject({
        disposition: 'retry_2m',
      });
      expect((await getDriveBackupMetadata()).attemptCount).toBe(2);

      await expect(executeDriveBackup(db, config, 'automatic')).rejects.toMatchObject({
        disposition: 'exhausted',
      });
      const exhausted = await getDriveBackupMetadata();
      expect(exhausted.attemptCount).toBe(3);
      expect(exhausted.status).toBe('failed');
      expect(exhausted.exhaustedPeriod).not.toBeNull();
      expect(notifyAutoBackupFailed).toHaveBeenCalledTimes(1);
    } finally {
      uploadSpy.mockRestore();
    }
  });

  it('disables Auto Backup without consuming retries on authentication failure or account mismatch', async () => {
    const uploadSpy = jest
      .spyOn(GoogleDriveService.prototype, 'uploadAutomaticBackup')
      .mockRejectedValue(new GoogleReauthorizationRequiredError());

    try {
      await expect(executeDriveBackup(createDatabase(), config, 'automatic')).rejects.toMatchObject(
        { category: 'authentication', disposition: 'auth_disabled' },
      );
      const state = await getDriveBackupMetadata();
      expect(state.automaticBackupEnabled).toBe(false);
      expect(state.nextScheduledAt).toBeNull();
      expect(state.status).toBe('account_unavailable');
      expect(state.attemptCount).toBe(0);
      expect(notifyAutoBackupAccountDisconnected).toHaveBeenCalledTimes(1);
    } finally {
      uploadSpy.mockRestore();
    }
  });

  it('blocks upload when live google_account_identity does not match backup account', async () => {
    await SecureStore.setItemAsync(
      'google_account_identity',
      JSON.stringify({ id: 'different-user', email: 'other@example.com' }),
    );
    const uploadSpy = jest.spyOn(GoogleDriveService.prototype, 'uploadAutomaticBackup');
    try {
      await expect(executeDriveBackup(createDatabase(), config, 'automatic')).rejects.toMatchObject(
        { category: 'authentication', disposition: 'auth_disabled' },
      );
      expect(uploadSpy).not.toHaveBeenCalled();
    } finally {
      uploadSpy.mockRestore();
    }
  });

  it('throws DriveBackupBusyError when the shared lock is already held', async () => {
    const activeLock = JSON.stringify({
      owner: 'other-op',
      kind: 'restore',
      expiresAt: Date.now() + 60_000,
    });
    await expect(
      executeDriveBackup(createDatabase(activeLock), config, 'automatic'),
    ).rejects.toBeInstanceOf(DriveBackupBusyError);
  });

  it('disableAutoBackupForAuthUnavailable notifies only if Auto Backup was enabled', async () => {
    await saveDriveBackupMetadata({
      ...(await getDriveBackupMetadata()),
      automaticBackupEnabled: false,
    });
    await disableAutoBackupForAuthUnavailable();
    expect(notifyAutoBackupAccountDisconnected).not.toHaveBeenCalled();
  });
});
