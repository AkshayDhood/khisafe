import type { DbClient } from '../connection/adapter';
import schemaConfig from '../schemaVersion.json';
import { MIGRATION_001_CORE_FINANCE } from '../migrations/001_core_finance';
import { MIGRATION_002_TRANSACTIONS_AND_SMS } from '../migrations/002_transactions_and_sms';
import { MIGRATION_003_LOAN_HISTORY_AND_EMI } from '../migrations/003_loan_history_and_emi';
import { MIGRATION_004_INVESTMENTS } from '../migrations/004_investments';
import { MIGRATION_005_VAULT } from '../migrations/005_vault';

export const CURRENT_SCHEMA_VERSION = schemaConfig.version;

interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const MIGRATIONS: readonly Migration[] = [
  { version: 1, name: '001_core_finance', sql: MIGRATION_001_CORE_FINANCE },
  { version: 2, name: '002_transactions_and_sms', sql: MIGRATION_002_TRANSACTIONS_AND_SMS },
  { version: 3, name: '003_loan_history_and_emi', sql: MIGRATION_003_LOAN_HISTORY_AND_EMI },
  { version: 4, name: '004_investments', sql: MIGRATION_004_INVESTMENTS },
  { version: 5, name: '005_vault', sql: MIGRATION_005_VAULT },
];

/**
 * Migration orchestrator for Khisafe.
 * Applies consolidated migrations in deterministic version order up to CURRENT_SCHEMA_VERSION.
 * Configures foreign keys, WAL mode, busy timeout, and updates PRAGMA user_version.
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
