import type { DbClient } from '../../core/database/connection/adapter';
import { createId } from '../../shared/utils/ids';

export type BackupOperationKind = 'manual_backup' | 'automatic_backup' | 'restore';

export const BACKUP_OPERATION_LOCK_KEY = 'backup_operation_lock';
const LOCK_TTL_MS = 15 * 60 * 1000;
const LOCK_RENEWAL_INTERVAL_MS = 5 * 60 * 1000;

type PersistedLock = {
  owner: string;
  kind: BackupOperationKind;
  expiresAt: number;
};

export class BackupOperationBusyError extends Error {
  constructor(readonly activeKind: BackupOperationKind | null = null) {
    super(
      activeKind === 'restore'
        ? 'A restore operation is currently in progress. Please wait for it to finish.'
        : 'A backup operation is currently in progress. Please wait for it to finish.',
    );
    this.name = 'BackupOperationBusyError';
  }
}

export class BackupOperationLockLostError extends Error {
  constructor() {
    super('The backup operation lock was lost before the operation could finish.');
    this.name = 'BackupOperationLockLostError';
  }
}

type LockListener = (activeKind: BackupOperationKind | null) => void;

let localActiveOwner: string | null = null;
let localActiveKind: BackupOperationKind | null = null;
const listeners = new Set<LockListener>();

function notifyListeners(): void {
  for (const listener of listeners) {
    try {
      listener(localActiveKind);
    } catch {
      // Listeners handle their own errors.
    }
  }
}

export function getActiveBackupOperation(): BackupOperationKind | null {
  return localActiveKind;
}

export function subscribeBackupOperationLock(listener: LockListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function parsePersistedLock(value: string): PersistedLock | null {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object') return null;
    const record = parsed as Partial<PersistedLock>;
    if (
      typeof record.owner !== 'string' ||
      record.owner.length === 0 ||
      (record.kind !== 'manual_backup' &&
        record.kind !== 'automatic_backup' &&
        record.kind !== 'restore') ||
      typeof record.expiresAt !== 'number' ||
      !Number.isSafeInteger(record.expiresAt)
    ) {
      return null;
    }
    return { owner: record.owner, kind: record.kind, expiresAt: record.expiresAt };
  } catch {
    return null;
  }
}

async function didChangeRows(transactionDb: DbClient): Promise<boolean> {
  const row = await transactionDb.get<{ count: number }>('SELECT changes() AS count');
  return (row?.count ?? 0) > 0;
}

export type BackupLockHandle = {
  owner: string;
  kind: BackupOperationKind;
  signal: AbortSignal;
  assertOwned: () => Promise<void>;
  release: () => Promise<void>;
};

/**
 * Acquires the single shared atomic lock guarding manual backup, automatic backup,
 * and restore operations across both the active UI runtime and headless background
 * WorkManager executions.
 */
export async function acquireBackupOperationLock(
  db: DbClient,
  kind: BackupOperationKind,
): Promise<BackupLockHandle> {
  const owner = createId();
  const now = Date.now();
  let acquired = false;
  let blockingKind: BackupOperationKind | null = localActiveKind;

  if (localActiveOwner === null) {
    await db.withExclusiveTransaction(async (transactionDb) => {
      const existing = await transactionDb.get<{ value: string }>(
        'SELECT value FROM app_settings WHERE key = ?',
        [BACKUP_OPERATION_LOCK_KEY],
      );
      if (existing) {
        const parsed = parsePersistedLock(existing.value);
        if (parsed && parsed.expiresAt > now) {
          blockingKind = parsed.kind;
          return;
        }
        await transactionDb.run('UPDATE app_settings SET value = ? WHERE key = ? AND value = ?', [
          JSON.stringify({ owner, kind, expiresAt: now + LOCK_TTL_MS }),
          BACKUP_OPERATION_LOCK_KEY,
          existing.value,
        ]);
        acquired = await didChangeRows(transactionDb);
        return;
      }
      await transactionDb.run(
        `INSERT INTO app_settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO NOTHING`,
        [BACKUP_OPERATION_LOCK_KEY, JSON.stringify({ owner, kind, expiresAt: now + LOCK_TTL_MS })],
      );
      const inserted = await transactionDb.get<{ value: string }>(
        'SELECT value FROM app_settings WHERE key = ?',
        [BACKUP_OPERATION_LOCK_KEY],
      );
      if (inserted) {
        const parsed = parsePersistedLock(inserted.value);
        if (parsed?.owner === owner) {
          acquired = true;
        } else {
          blockingKind = parsed?.kind ?? null;
        }
      }
    });
  }

  if (!acquired) {
    throw new BackupOperationBusyError(blockingKind);
  }

  localActiveOwner = owner;
  localActiveKind = kind;
  notifyListeners();

  const abortController = new AbortController();
  let lockLost = false;
  let released = false;
  let renewalInFlight: Promise<void> = Promise.resolve();
  let renewing = false;

  const renewLease = async () => {
    if (lockLost || released) return;
    if (renewing) {
      await renewalInFlight;
      return;
    }
    renewing = true;
    renewalInFlight = (async () => {
      try {
        let renewed = false;
        await db.withExclusiveTransaction(async (transactionDb) => {
          const row = await transactionDb.get<{ value: string }>(
            'SELECT value FROM app_settings WHERE key = ?',
            [BACKUP_OPERATION_LOCK_KEY],
          );
          if (!row) return;
          const parsed = parsePersistedLock(row.value);
          const ts = Date.now();
          if (!parsed || parsed.owner !== owner || parsed.expiresAt <= ts) return;
          const expiresAt = Math.max(ts + LOCK_TTL_MS, parsed.expiresAt + 1);
          await transactionDb.run('UPDATE app_settings SET value = ? WHERE key = ? AND value = ?', [
            JSON.stringify({ owner, kind, expiresAt }),
            BACKUP_OPERATION_LOCK_KEY,
            row.value,
          ]);
          renewed = await didChangeRows(transactionDb);
        });
        if (!renewed) {
          lockLost = true;
          abortController.abort();
        }
      } catch {
        lockLost = true;
        abortController.abort();
      } finally {
        renewing = false;
      }
    })();
    await renewalInFlight;
  };

  const renewalTimer = setInterval(() => {
    void renewLease();
  }, LOCK_RENEWAL_INTERVAL_MS);

  return {
    owner,
    kind,
    signal: abortController.signal,
    assertOwned: async () => {
      await renewLease();
      if (lockLost) throw new BackupOperationLockLostError();
    },
    release: async () => {
      if (released) return;
      released = true;
      clearInterval(renewalTimer);
      await renewalInFlight;
      try {
        await db.withExclusiveTransaction(async (transactionDb) => {
          const row = await transactionDb.get<{ value: string }>(
            'SELECT value FROM app_settings WHERE key = ?',
            [BACKUP_OPERATION_LOCK_KEY],
          );
          if (!row) return;
          const parsed = parsePersistedLock(row.value);
          if (parsed?.owner !== owner) return;
          await transactionDb.run('DELETE FROM app_settings WHERE key = ? AND value = ?', [
            BACKUP_OPERATION_LOCK_KEY,
            row.value,
          ]);
        });
      } catch {
        // Ignore lock release failures; TTL guards eventual expiry.
      } finally {
        if (localActiveOwner === owner) {
          localActiveOwner = null;
          localActiveKind = null;
          notifyListeners();
        }
      }
    },
  };
}
