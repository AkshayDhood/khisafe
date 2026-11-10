import { nowIso } from '../../shared/utils/dates';
import type { DbClient } from './adapter';
import { MIGRATION_001 } from './migrations/001_initial';
import { MIGRATION_002 } from './migrations/002_indexes';
import { MIGRATION_003 } from './migrations/003_default_category_names';
import { MIGRATION_004 } from './migrations/004_sms_review';
import { MIGRATION_005 } from './migrations/005_loan_settlement';
import { MIGRATION_006 } from './migrations/006_auto_settle_repaid_loans';
import { MIGRATION_007 } from './migrations/007_sms_review_details';
import { MIGRATION_008 } from './migrations/008_list_order_indexes';
import { MIGRATION_009 } from './migrations/009_transaction_datetime';
import { MIGRATION_010 } from './migrations/010_fixed_deposits';
import { MIGRATION_011 } from './migrations/011_fixed_deposit_lifecycle';

const MIGRATIONS: { version: number; sql: string }[] = [
  { version: 1, sql: MIGRATION_001 },
  { version: 2, sql: MIGRATION_002 },
  { version: 3, sql: MIGRATION_003 },
  { version: 4, sql: MIGRATION_004 },
  { version: 5, sql: MIGRATION_005 },
  { version: 6, sql: MIGRATION_006 },
  { version: 7, sql: MIGRATION_007 },
  { version: 8, sql: MIGRATION_008 },
  { version: 9, sql: MIGRATION_009 },
  { version: 10, sql: MIGRATION_010 },
  { version: 11, sql: MIGRATION_011 },
];

export async function migrate(db: DbClient, requireWal = false): Promise<void> {
  await db.exec('PRAGMA foreign_keys = ON;');
  await db.exec('PRAGMA busy_timeout = 5000;');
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
  await db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const applied = await db.all<{ version: number }>('SELECT version FROM schema_migrations');
  const appliedSet = new Set(applied.map((row) => row.version));

  for (const migration of MIGRATIONS) {
    if (appliedSet.has(migration.version)) {
      continue;
    }
    await db.withTransaction(async () => {
      await ensureReplayableColumns(db);
      await db.exec(migration.sql);
      await db.run('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', [
        migration.version,
        nowIso(),
      ]);
    });
  }
}

async function ensureReplayableColumns(db: DbClient): Promise<void> {
  const hasColumn = async (table: string, column: string): Promise<boolean> =>
    (await db.all<{ name: string }>(`PRAGMA table_info(${table})`)).some(
      (row) => row.name === column,
    );

  if ((await hasTable(db, 'loans')) && !(await hasColumn('loans', 'is_settled'))) {
    await db.exec(
      'ALTER TABLE loans ADD COLUMN is_settled INTEGER NOT NULL DEFAULT 0 CHECK (is_settled IN (0, 1))',
    );
  }
  if ((await hasTable(db, 'transactions')) && !(await hasColumn('transactions', 'local_time'))) {
    await db.exec('ALTER TABLE transactions ADD COLUMN local_time TEXT');
  }
  if (
    (await hasTable(db, 'transactions')) &&
    !(await hasColumn('transactions', 'transaction_datetime'))
  ) {
    await db.exec('ALTER TABLE transactions ADD COLUMN transaction_datetime TEXT');
  }
  if (
    (await hasTable(db, 'pending_sms_transactions')) &&
    !(await hasColumn('pending_sms_transactions', 'local_time'))
  ) {
    await db.exec('ALTER TABLE pending_sms_transactions ADD COLUMN local_time TEXT');
  }
  if (
    (await hasTable(db, 'pending_sms_transactions')) &&
    !(await hasColumn('pending_sms_transactions', 'transaction_datetime'))
  ) {
    await db.exec('ALTER TABLE pending_sms_transactions ADD COLUMN transaction_datetime TEXT');
  }
  if (
    (await hasTable(db, 'pending_sms_transactions')) &&
    !(await hasColumn('pending_sms_transactions', 'counterparty_account_id'))
  ) {
    await db.exec(
      'ALTER TABLE pending_sms_transactions ADD COLUMN counterparty_account_id TEXT REFERENCES accounts(id)',
    );
  }
}

async function hasTable(db: DbClient, table: string): Promise<boolean> {
  const row = await db.get<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
    [table],
  );
  return Boolean(row);
}

export const CURRENT_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1]?.version ?? 0;
