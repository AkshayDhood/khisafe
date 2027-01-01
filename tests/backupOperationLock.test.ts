import { describe, expect, it } from '@jest/globals';
import type { DbClient } from '../src/core/database/connection/adapter';
import {
  acquireBackupOperationLock,
  BACKUP_OPERATION_LOCK_KEY,
  BackupOperationBusyError,
  getActiveBackupOperation,
  subscribeBackupOperationLock,
} from '../src/services/backup/backupOperationLock';

function createLockDb(initial: string | null = null): DbClient {
  let lockValue = initial;
  let lastChanges = 0;
  let tail = Promise.resolve();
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
        if (lockValue !== null && (params?.[1] === undefined || lockValue === params[1])) {
          lockValue = null;
          lastChanges = 1;
        }
      }
    },
    withExclusiveTransaction: async <T>(fn: (tx: DbClient) => Promise<T>) => {
      const prev = tail;
      let release!: () => void;
      tail = new Promise<void>((resolve) => {
        release = resolve;
      });
      await prev;
      try {
        return await fn(db as unknown as DbClient);
      } finally {
        release();
      }
    },
  };
  return db as unknown as DbClient;
}

describe('Shared backup/restore operation lock', () => {
  it('acquires exclusively, notifies subscribers, blocks concurrent operations, and releases cleanly', async () => {
    const db = createLockDb();
    const events: (string | null)[] = [];
    const unsubscribe = subscribeBackupOperationLock((kind) => events.push(kind));

    try {
      const lock = await acquireBackupOperationLock(db, 'manual_backup');
      expect(getActiveBackupOperation()).toBe('manual_backup');
      expect(events).toEqual(['manual_backup']);

      await expect(acquireBackupOperationLock(db, 'restore')).rejects.toBeInstanceOf(
        BackupOperationBusyError,
      );
      await expect(acquireBackupOperationLock(db, 'automatic_backup')).rejects.toBeInstanceOf(
        BackupOperationBusyError,
      );

      await lock.release();
      expect(getActiveBackupOperation()).toBeNull();
      expect(events).toEqual(['manual_backup', null]);
      expect(
        await db.get('SELECT value FROM app_settings WHERE key = ?', [BACKUP_OPERATION_LOCK_KEY]),
      ).toBeUndefined();
    } finally {
      unsubscribe();
    }
  });

  it('reclaims an expired persisted lock', async () => {
    const expired = JSON.stringify({
      owner: 'dead-process',
      kind: 'automatic_backup',
      expiresAt: Date.now() - 1_000,
    });
    const db = createLockDb(expired);
    const lock = await acquireBackupOperationLock(db, 'restore');
    expect(lock.kind).toBe('restore');
    await lock.release();
  });

  it('blocks when an active persisted lock from another runtime exists', async () => {
    const active = JSON.stringify({
      owner: 'other-runtime',
      kind: 'restore',
      expiresAt: Date.now() + 60_000,
    });
    const db = createLockDb(active);
    await expect(acquireBackupOperationLock(db, 'automatic_backup')).rejects.toMatchObject({
      name: 'BackupOperationBusyError',
      activeKind: 'restore',
    });
  });
});
