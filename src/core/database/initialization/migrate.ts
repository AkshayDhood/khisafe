import { nowIso } from '../../../shared/utils/dates';
import type { DbClient } from '../connection/adapter';
import { MIGRATION_001_CORE_TABLES } from '../migrations/001_core_tables';
import { MIGRATION_002_TRANSACTION_TABLES } from '../migrations/002_transaction_tables';
import { MIGRATION_003_LOAN_TABLES } from '../migrations/003_loan_tables';
import { MIGRATION_004_BUDGET_AND_RECURRING_TABLES } from '../migrations/004_budget_and_recurring_tables';
import { MIGRATION_005_INVESTMENT_TABLES } from '../migrations/005_investment_tables';
import { MIGRATION_006_SMS_RULES_TABLE } from '../migrations/006_sms_rules_table';
import { MIGRATION_007_RECURRING_DEPOSITS_AND_ACTIVITY } from '../migrations/007_recurring_deposits_and_activity';
import { MIGRATION_008_RD_NOTES_AND_PAUSE } from '../migrations/008_rd_notes_and_pause';
import { MIGRATION_009_MUTUAL_FUNDS } from '../migrations/009_mutual_funds';

const MIGRATIONS: { version: number; sql: string }[] = [
  { version: 1, sql: MIGRATION_001_CORE_TABLES },
  { version: 2, sql: MIGRATION_002_TRANSACTION_TABLES },
  { version: 3, sql: MIGRATION_003_LOAN_TABLES },
  { version: 4, sql: MIGRATION_004_BUDGET_AND_RECURRING_TABLES },
  { version: 5, sql: MIGRATION_005_INVESTMENT_TABLES },
  { version: 6, sql: MIGRATION_006_SMS_RULES_TABLE },
  { version: 7, sql: MIGRATION_007_RECURRING_DEPOSITS_AND_ACTIVITY },
  { version: 8, sql: MIGRATION_008_RD_NOTES_AND_PAUSE },
  { version: 9, sql: MIGRATION_009_MUTUAL_FUNDS },
];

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
  await db.exec(
    `
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY NOT NULL,
      applied_at TEXT NOT NULL
    );
  `,
    'migration_tracking',
  );

  for (const migration of MIGRATIONS) {
    await db.withExclusiveTransaction(async (transactionDb) => {
      const alreadyApplied = await transactionDb.get<{ version: number }>(
        'SELECT version FROM schema_migrations WHERE version = ?',
        [migration.version],
      );

      if (alreadyApplied) {
        return;
      }

      await transactionDb.exec(migration.sql, `migration_${migration.version}`);

      await transactionDb.run('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', [
        migration.version,
        nowIso(),
      ]);
    });
  }
}

export const CURRENT_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1]?.version ?? 0;
