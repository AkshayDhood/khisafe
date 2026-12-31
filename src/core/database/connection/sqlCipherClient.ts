import { NativeModules } from 'react-native';
import type { DbClient, SqlValue } from './adapter';
import { serializeSqliteWrite, withSqliteBusyRetry } from './sqliteBusy';

type NativeSqlCipherModule = {
  openDatabase: () => Promise<void>;
  exec: (sql: string, transactionId: string | null, context: string | null) => Promise<void>;
  run: (sql: string, params: SqlValue[], transactionId: string | null) => Promise<void>;
  get: <T>(sql: string, params: SqlValue[], transactionId: string | null) => Promise<T | null>;
  all: <T>(sql: string, params: SqlValue[], transactionId: string | null) => Promise<T[]>;
  beginTransaction: (parentTransactionId: string | null) => Promise<string>;
  commitTransaction: (transactionId: string) => Promise<void>;
  rollbackTransaction: (transactionId: string) => Promise<void>;
  closeConnection: () => Promise<void>;
};

let pendingWriteCount = 0;
const inFlightReads = new Set<Promise<unknown>>();
let closingPromise: Promise<void> | null = null;

function trackInFlightRead<T>(operation: () => Promise<T>): Promise<T> {
  const promise = operation().finally(() => {
    inFlightReads.delete(promise);
  });
  inFlightReads.add(promise);
  return promise;
}

class SqlCipherDbClient implements DbClient {
  constructor(
    private readonly native: NativeSqlCipherModule,
    private readonly transactionId: string | null = null,
  ) {}

  async exec(sql: string, context?: string): Promise<void> {
    await this.performWrite(() => this.native.exec(sql, this.transactionId, context ?? null));
  }

  async run(sql: string, params: SqlValue[] = []): Promise<void> {
    await this.performWrite(() => this.native.run(sql, params, this.transactionId));
  }

  async get<T>(sql: string, params: SqlValue[] = []): Promise<T | undefined> {
    const row = await this.performRead(() => this.native.get<T>(sql, params, this.transactionId));
    return row ?? undefined;
  }

  async all<T>(sql: string, params: SqlValue[] = []): Promise<T[]> {
    return this.performRead(() => this.native.all<T>(sql, params, this.transactionId));
  }

  async withTransaction<T>(fn: (transactionDb: DbClient) => Promise<T>): Promise<T> {
    return this.withTransactionLock(() => this.runTransaction(fn));
  }

  async withExclusiveTransaction<T>(fn: (transactionDb: DbClient) => Promise<T>): Promise<T> {
    return this.withTransactionLock(() => this.runTransaction(fn));
  }

  private performWrite<T>(operation: () => Promise<T>): Promise<T> {
    if (this.transactionId) return operation();
    pendingWriteCount += 1;
    return serializeSqliteWrite(() => withSqliteBusyRetry(operation)).finally(() => {
      pendingWriteCount -= 1;
    });
  }

  private performRead<T>(operation: () => Promise<T>): Promise<T> {
    // Inside an explicit transaction, execute directly on the transaction frame.
    if (this.transactionId) return operation();
    // If any write/transaction is queued or active, or a close is in progress,
    // serialize behind the JS write queue so reads never overtake earlier writes
    // or race against connection shutdown.
    if (pendingWriteCount > 0 || closingPromise !== null) {
      return serializeSqliteWrite(() => withSqliteBusyRetry(operation));
    }
    // No pending writes or close: pipeline reads directly to the native single-thread
    // FIFO KhisafeSqlCipherDatabase queue and track them so close/reset can drain safely.
    return trackInFlightRead(() => withSqliteBusyRetry(operation));
  }

  private withTransactionLock<T>(operation: () => Promise<T>): Promise<T> {
    if (this.transactionId) return operation();
    pendingWriteCount += 1;
    return serializeSqliteWrite(operation).finally(() => {
      pendingWriteCount -= 1;
    });
  }

  private async runTransaction<T>(fn: (transactionDb: DbClient) => Promise<T>): Promise<T> {
    const transactionId = await this.native.beginTransaction(this.transactionId);
    const transactionDb = new SqlCipherDbClient(this.native, transactionId);
    let commitAttempted = false;
    try {
      const result = await fn(transactionDb);
      commitAttempted = true;
      await this.native.commitTransaction(transactionId);
      return result;
    } catch (cause) {
      if (commitAttempted) throw cause;
      try {
        await this.native.rollbackTransaction(transactionId);
      } catch (rollbackCause) {
        throw new SqlCipherRollbackError(cause, rollbackCause);
      }
      throw cause;
    }
  }
}

class SqlCipherRollbackError extends Error {
  constructor(
    readonly transactionError: unknown,
    readonly rollbackError: unknown,
  ) {
    super('The database transaction failed and could not be rolled back.');
    this.name = 'SqlCipherRollbackError';
  }
}

export async function createSqlCipherClient(): Promise<DbClient> {
  const native = getNativeModule();
  await native.openDatabase();
  return new SqlCipherDbClient(native);
}

export async function closeSqlCipherConnection(): Promise<void> {
  if (closingPromise) return closingPromise;
  const closeTask = (async () => {
    while (inFlightReads.size > 0) {
      await Promise.allSettled([...inFlightReads]);
    }
    await getNativeModule().closeConnection();
  })();
  closingPromise = closeTask;
  try {
    await closeTask;
  } finally {
    if (closingPromise === closeTask) closingPromise = null;
  }
}

function getNativeModule(): NativeSqlCipherModule {
  const module = NativeModules.KhisafeSqlCipherDatabase as
    Partial<NativeSqlCipherModule> | undefined;
  if (
    !module ||
    typeof module.openDatabase !== 'function' ||
    typeof module.exec !== 'function' ||
    typeof module.run !== 'function' ||
    typeof module.get !== 'function' ||
    typeof module.all !== 'function' ||
    typeof module.beginTransaction !== 'function' ||
    typeof module.commitTransaction !== 'function' ||
    typeof module.rollbackTransaction !== 'function' ||
    typeof module.closeConnection !== 'function'
  ) {
    throw new Error('The native SQLCipher database module is unavailable');
  }
  return module as NativeSqlCipherModule;
}
