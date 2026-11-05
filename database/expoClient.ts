import * as SQLite from 'expo-sqlite';
import { Platform } from 'react-native';
import type { DbClient, SqlValue } from './adapter';
import { migrate } from './migrate';
import { seedIfEmpty } from './seed';
import { createResettableInitializer } from './resettableInitializer';
import { serializeSqliteWrite } from './sqliteBusy';

const SQLITE_BUSY_TIMEOUT_MS = 5000;

class ExpoSqliteClient implements DbClient {
  constructor(private readonly db: SQLite.SQLiteDatabase) {}

  async exec(sql: string): Promise<void> {
    await this.db.execAsync(sql);
  }

  async run(sql: string, params: SqlValue[] = []): Promise<void> {
    await this.db.runAsync(sql, params);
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
    return serializeSqliteWrite(async () => {
      let result!: T;
      if (Platform.OS === 'web') {
        await this.db.withTransactionAsync(async () => {
          result = await fn(this);
        });
      } else {
        await this.db.withExclusiveTransactionAsync(async (transaction) => {
          const transactionClient = new ExpoSqliteClient(transaction);
          await transactionClient.exec(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS};`);
          result = await fn(transactionClient);
        });
      }
      return result;
    });
  }
}

export const DATABASE_NAME = 'paisa.db';

const database = createResettableInitializer(async (): Promise<DbClient> => {
  const sqlite = await SQLite.openDatabaseAsync(DATABASE_NAME);
  const client = new ExpoSqliteClient(sqlite);
  await client.exec(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS};`);
  await migrate(client);
  await seedIfEmpty(client);
  return client;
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
