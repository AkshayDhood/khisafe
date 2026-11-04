import * as SQLite from 'expo-sqlite';
import type { DbClient, SqlValue } from './adapter';
import { migrate } from './migrate';
import { seedIfEmpty } from './seed';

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
}

let clientPromise: Promise<DbClient> | null = null;

export const DATABASE_NAME = 'paisa.db';

export async function getDatabase(): Promise<DbClient> {
  if (!clientPromise) {
    clientPromise = (async () => {
      const sqlite = await SQLite.openDatabaseAsync(DATABASE_NAME);
      const client = new ExpoSqliteClient(sqlite);
      await migrate(client);
      await seedIfEmpty(client);
      return client;
    })();
  }
  return clientPromise;
}

export async function resetDatabaseCache(): Promise<void> {
  clientPromise = null;
}
