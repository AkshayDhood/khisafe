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

class SqlCipherDbClient implements DbClient {
  constructor(
    private readonly native: NativeSqlCipherModule,
    private readonly transactionId: string | null = null,
  ) {}

  async exec(sql: string, context?: string): Promise<void> {
    await this.perform(() => this.native.exec(sql, this.transactionId, context ?? null));
  }

  async run(sql: string, params: SqlValue[] = []): Promise<void> {
    await this.perform(() => this.native.run(sql, params, this.transactionId));
  }

  async get<T>(sql: string, params: SqlValue[] = []): Promise<T | undefined> {
    const row = await this.perform(() => this.native.get<T>(sql, params, this.transactionId));
    return row ?? undefined;
  }

  async all<T>(sql: string, params: SqlValue[] = []): Promise<T[]> {
    return this.perform(() => this.native.all<T>(sql, params, this.transactionId));
  }

  async withTransaction<T>(fn: (transactionDb: DbClient) => Promise<T>): Promise<T> {
    return this.withTransactionLock(() => this.runTransaction(fn));
  }

  async withExclusiveTransaction<T>(fn: (transactionDb: DbClient) => Promise<T>): Promise<T> {
    return this.withTransactionLock(() => this.runTransaction(fn));
  }

  private perform<T>(operation: () => Promise<T>): Promise<T> {
    if (this.transactionId) return operation();
    return serializeSqliteWrite(() => withSqliteBusyRetry(operation));
  }

  private withTransactionLock<T>(operation: () => Promise<T>): Promise<T> {
    if (this.transactionId) return operation();
    return serializeSqliteWrite(operation);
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

export class SqlCipherRollbackError extends Error {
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

export function closeSqlCipherConnection(): Promise<void> {
  return getNativeModule().closeConnection();
}

function getNativeModule(): NativeSqlCipherModule {
  const module = (NativeModules.KhisafeSqlCipherDatabase ??
    NativeModules.KhisafeSqlCipherDatabase) as Partial<NativeSqlCipherModule> | undefined;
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
