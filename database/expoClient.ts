import * as SQLite from 'expo-sqlite';
import { Platform } from 'react-native';
import type { DbClient, SqlValue } from './adapter';
import { migrate } from './migrate';
import { seedIfEmpty } from './seed';
import { sqliteOperationName } from './sqliteTransaction';
import { serializeSqliteWrite, withSqliteBusyRetry } from './sqliteBusy';
import { ValidationError } from '../domain/validation';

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
    return serializeSqliteWrite(() =>
      withSqliteBusyRetry(async () => {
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
            } catch (rollbackError) {
              console.error('[paisa-sqlite] stage=rollback result=failure');
            }
          }
          throw error;
        }
      }),
    );
  }
}

export const DATABASE_NAME = 'paisa.db';

let activeConnection: SQLite.SQLiteDatabase | null = null;
let activeDatabase: Promise<DbClient> | null = null;

async function openDatabaseConnection(): Promise<DbClient> {
  const sqlite = await SQLite.openDatabaseAsync(DATABASE_NAME);
  try {
    const client = new ExpoSqliteClient(sqlite);
    await client.exec(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS};`);
    await migrate(client, Platform.OS !== 'web');
    await seedIfEmpty(client);
    activeConnection = sqlite;
    return client;
  } catch (error) {
    try {
      await sqlite.closeAsync();
    } catch {
      console.error('[paisa-sqlite] stage=initialization_close result=failure');
    }
    throw error;
  }
}

export function getDatabase(): Promise<DbClient> {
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
