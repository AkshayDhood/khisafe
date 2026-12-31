import type { DbClient } from '../connection/adapter';
import schemaConfig from '../schemaVersion.json';
import { MIGRATION_001_INITIAL_SCHEMA } from '../migrations/001_initial_schema';

export const CURRENT_SCHEMA_VERSION = schemaConfig.version;

interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const MIGRATIONS: readonly Migration[] = [
  {
    version: CURRENT_SCHEMA_VERSION,
    name: '001_initial_schema',
    sql: MIGRATION_001_INITIAL_SCHEMA,
  },
];

/**
 * Migration orchestrator for Khisafe.
 * Applies the clean baseline schema for fresh installs and configures
 * foreign keys, WAL journal mode, busy timeout, and PRAGMA user_version.
 */
export async function migrate(db: DbClient, requireWal = false): Promise<void> {
  await db.exec('PRAGMA foreign_keys = ON;', 'migration_foreign_keys');
  await db.exec('PRAGMA busy_timeout = 5000;', 'migration_busy_timeout');

  const currentJournalMode = await db.get<{ journal_mode: string }>('PRAGMA journal_mode');
  if (currentJournalMode?.journal_mode.toLowerCase() !== 'wal') {
    const configuredJournalMode = await db.get<{ journal_mode: string }>(
      'PRAGMA journal_mode = WAL',
    );
    if (requireWal && configuredJournalMode?.journal_mode.toLowerCase() !== 'wal') {
      throw new Error(
        `SQLite requires WAL journal mode; found ${configuredJournalMode?.journal_mode ?? 'unknown'}`,
      );
    }
  }

  await db.withExclusiveTransaction(async (transactionDb) => {
    const userVersionRow = await transactionDb.get<{ user_version: number }>('PRAGMA user_version');
    const currentVersion = Number(userVersionRow?.user_version ?? 0);

    for (const migration of MIGRATIONS) {
      if (currentVersion < migration.version) {
        await transactionDb.exec(migration.sql, `migration_${migration.version}`);
        await transactionDb.exec(
          `PRAGMA user_version = ${migration.version};`,
          `user_version_${migration.version}`,
        );
      }
    }
  });
}
