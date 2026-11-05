import * as SQLite from 'expo-sqlite';
import { Platform } from 'react-native';
import type { DbClient, SqlValue } from './adapter';
import { migrate } from './migrate';
import { seedIfEmpty } from './seed';
import { createResettableInitializer } from './resettableInitializer';
import { sqliteOperationName, withSerializedSqliteTransaction } from './sqliteTransaction';
import { serializeSqliteWrite } from './sqliteBusy';

const SQLITE_BUSY_TIMEOUT_MS = 5000;

class ExpoSqliteClient implements DbClient {
  constructor(
    private readonly db: SQLite.SQLiteDatabase,
    private readonly transactionConnection = false,
  ) {}

  async exec(sql: string): Promise<void> {
    await this.db.execAsync(sql);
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
    if (this.transactionConnection) await execute();
    else await serializeSqliteWrite(execute);
  }

  async get<T>(sql: string, params: SqlValue[] = []): Promise<T | undefined> {
    const row = await this.db.getFirstAsync<T>(sql, params);
    return row ?? undefined;
  }

  async all<T>(sql: string, params: SqlValue[] = []): Promise<T[]> {
    return this.db.getAllAsync<T>(sql, params);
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
    return withSerializedSqliteTransaction(async () => {
      const sqlite = await SQLite.openDatabaseAsync(DATABASE_NAME, { useNewConnection: true });
      return {
        db: new ExpoSqliteClient(sqlite, true),
        close: () => sqlite.closeAsync(),
      };
    }, fn, SQLITE_BUSY_TIMEOUT_MS);
  }
}

export const DATABASE_NAME = 'paisa.db';

const database = createResettableInitializer(async (): Promise<DbClient> => {
  const sqlite = await SQLite.openDatabaseAsync(DATABASE_NAME);
  try {
    const client = new ExpoSqliteClient(sqlite);
    await client.exec(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS};`);
    await migrate(client, Platform.OS !== 'web');
    await seedIfEmpty(client);
    return client;
  } catch (error) {
    try {
      await sqlite.closeAsync();
    } catch {
      console.error('[paisa-sqlite] stage=initialization_close result=failure');
    }
    throw error;
  }
});

export function getDatabase(): Promise<DbClient> {
  return database.get();
}

export async function withFreshDatabase<T>(operation: (db: DbClient) => Promise<T>): Promise<T> {
  const sqlite = await SQLite.openDatabaseAsync(DATABASE_NAME, { useNewConnection: true });
  try {
    const client = new ExpoSqliteClient(sqlite);
    await client.exec(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS};`);
    return await operation(client);
  } finally {
    await sqlite.closeAsync();
  }
}

export async function resetDatabaseCache(): Promise<void> {
  database.reset();
}
