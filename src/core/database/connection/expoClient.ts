import * as SQLite from 'expo-sqlite';
import { Platform } from 'react-native';
import type { DbClient, SqlValue } from './adapter';
import { CURRENT_SCHEMA_VERSION, migrate } from '../initialization/migrate';
import { seedIfEmpty } from '../initialization/seed';
import { sqliteOperationName } from '../transactions/sqliteTransaction';
import { serializeSqliteWrite, withSqliteBusyRetry } from './sqliteBusy';
import {
  initializeWithReadiness,
  markSmsDatabaseNotReady,
  markSmsDatabaseReady,
} from './databaseReadiness';
import { ValidationError } from '../../../shared/utils/validation';
import { scrubSmsReviewData } from '../repositories/smsReview';

const SQLITE_BUSY_TIMEOUT_MS = 5000;

class ExpoSqliteClient implements DbClient {
  constructor(
    private readonly db: SQLite.SQLiteDatabase,
    private readonly transactionConnection = false,
    private readonly queueOperations = true,
  ) {}

  async exec(sql: string): Promise<void> {
    const execute = async () => {
      await this.db.execAsync(sql);
    };
    if (!this.queueOperations || this.transactionConnection) {
      await withSqliteBusyRetry(execute);
    } else {
      await serializeSqliteWrite(() => withSqliteBusyRetry(execute));
    }
  }

  async run(sql: string, params: SqlValue[] = []): Promise<void> {
    const execute = async () => {
      try {
        await this.db.runAsync(sql, params);
      } catch (error) {
        console.error(`[paisa-sqlite] operation=${sqliteOperationName(sql)} result=failure`);
        throw error;
      }
    };
    if (this.transactionConnection || !this.queueOperations) {
      await withSqliteBusyRetry(execute);
    } else {
      await serializeSqliteWrite(() => withSqliteBusyRetry(execute));
    }
  }

  async get<T>(sql: string, params: SqlValue[] = []): Promise<T | undefined> {
    const execute = async () => {
      const row = await this.db.getFirstAsync<T>(sql, params);
      return row ?? undefined;
    };
    if (this.transactionConnection || !this.queueOperations) return withSqliteBusyRetry(execute);
    return serializeSqliteWrite(() => withSqliteBusyRetry(execute));
  }

  async all<T>(sql: string, params: SqlValue[] = []): Promise<T[]> {
    const execute = () => this.db.getAllAsync<T>(sql, params);
    if (this.transactionConnection || !this.queueOperations) return withSqliteBusyRetry(execute);
    return serializeSqliteWrite(() => withSqliteBusyRetry(execute));
  }

  async withTransaction<T>(fn: () => Promise<T>): Promise<T> {
    let result: T | undefined;
    await this.db.withTransactionAsync(async () => {
      result = await fn();
    });
    return result as T;
  }

  async withExclusiveTransaction<T>(fn: (transactionDb: DbClient) => Promise<T>): Promise<T> {
    if (Platform.OS === 'web') {
      let result!: T;
      await this.db.withTransactionAsync(async () => {
        result = await fn(this);
      });
      return result;
    }
    return serializeSqliteWrite(() => {
      let rollbackFailed = false;
      let originalFailure: unknown;
      return withSqliteBusyRetry(async () => {
        if (rollbackFailed) throw originalFailure;
        let transactionStarted = false;
        let stage = 'begin_immediate';
        try {
          await this.db.execAsync(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS};`);
          await this.db.execAsync('BEGIN IMMEDIATE');
          transactionStarted = true;
          stage = 'transaction_body';
          const result = await fn(new ExpoSqliteClient(this.db, true));
          stage = 'commit';
          await this.db.execAsync('COMMIT');
          transactionStarted = false;
          return result;
        } catch (error) {
          if (!(error instanceof ValidationError)) {
            console.error(`[paisa-sqlite] stage=${stage} result=failure`);
          }
          if (transactionStarted) {
            try {
              await this.db.execAsync('ROLLBACK');
              transactionStarted = false;
            } catch {
              rollbackFailed = true;
              originalFailure = error;
              console.error('[paisa-sqlite] stage=rollback result=failure');
              await invalidateFailedConnection(this.db);
            }
          }
          throw error;
        }
      });
    });
  }
}

const DATABASE_NAME = 'paisa.db';

let activeConnection: SQLite.SQLiteDatabase | null = null;
let activeDatabase: Promise<DbClient> | null = null;
let connectionRecovery: Promise<void> | null = null;

function invalidateFailedConnection(connection: SQLite.SQLiteDatabase): Promise<void> {
  const isCachedConnection = activeConnection === connection;
  if (isCachedConnection) {
    activeConnection = null;
    activeDatabase = null;
  }

  const closePromise = Promise.resolve()
    .then(() => connection.closeAsync())
    .then(
      () => undefined,
      () => undefined,
    );
  if (!isCachedConnection) return closePromise;

  let recovery: Promise<void>;
  recovery = closePromise
    .then(() => serializeSqliteWrite(() => Promise.resolve()))
    .finally(() => {
      if (connectionRecovery === recovery) connectionRecovery = null;
    });
  connectionRecovery = recovery;
  return closePromise;
}

async function openDatabaseConnection(): Promise<DbClient> {
  const sqliteRef: { current: SQLite.SQLiteDatabase | null } = { current: null };
  try {
    const initialized = await initializeWithReadiness(
      markSmsDatabaseNotReady,
      async () => {
        const connection = await SQLite.openDatabaseAsync(DATABASE_NAME);
        sqliteRef.current = connection;
        const client = new ExpoSqliteClient(connection);
        await client.exec(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS};`);
        await migrate(client, Platform.OS !== 'web');
        await client.withExclusiveTransaction(async (transactionDb) => {
          await scrubSmsReviewData(transactionDb);
          await seedIfEmpty(transactionDb);
        });
        const smsDetectionSetting = await client.get<{ value: string }>(
          "SELECT value FROM app_settings WHERE key = 'sms_detection_enabled'",
        );
        return { client, smsDetectionEnabled: smsDetectionSetting?.value === '1' };
      },
      async ({ smsDetectionEnabled }) =>
        markSmsDatabaseReady(CURRENT_SCHEMA_VERSION, smsDetectionEnabled),
    );
    const connection = sqliteRef.current;
    if (!connection) throw new Error('SQLite connection initialization did not complete');
    activeConnection = connection;
    return initialized.client;
  } catch (error) {
    const connection = sqliteRef.current;
    if (connection) {
      try {
        await connection.closeAsync();
      } catch {
        console.error('[paisa-sqlite] stage=initialization_close result=failure');
      }
    }
    throw error;
  }
}

export function getDatabase(): Promise<DbClient> {
  if (connectionRecovery) {
    return connectionRecovery.then(() => getDatabase());
  }
  if (!activeDatabase) {
    let attempt: Promise<DbClient>;
    attempt = openDatabaseConnection().catch((cause) => {
      if (activeDatabase === attempt) activeDatabase = null;
      throw cause;
    });
    activeDatabase = attempt;
  }
  return activeDatabase;
}

export async function resetDatabaseConnection(): Promise<null> {
  return serializeSqliteWrite(async () => {
    const oldConnection = activeConnection;
    activeConnection = null;
    activeDatabase = null;
    if (oldConnection) {
      try {
        await oldConnection.closeAsync();
      } catch {
        console.error('[paisa-sqlite] stage=connection_close result=failure');
      }
    }
    return null;
  });
}
