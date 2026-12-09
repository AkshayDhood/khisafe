import type { DbClient } from '../connection/adapter';
import schemaConfig from '../schemaVersion.json';
import { MIGRATION_001_CORE_FINANCE } from '../migrations/001_core_finance';
import { MIGRATION_002_TRANSACTIONS_AND_LOANS } from '../migrations/002_transactions_and_loans';
import { MIGRATION_003_INVESTMENTS } from '../migrations/003_investments';
import { MIGRATION_004_VAULT } from '../migrations/004_vault';
import { MIGRATION_005_INDIVIDUAL_BANK_ACCOUNTS } from '../migrations/005_individual_bank_accounts';
import { MIGRATION_006_SMS_TRANSFER_MATCHING } from '../migrations/006_sms_transfer_matching';
import { MIGRATION_007_LOAN_EMI } from '../migrations/007_loan_emi';
import { MIGRATION_008_VAULT_REMINDERS } from '../migrations/008_vault_reminders';
import { MIGRATION_009_REMOVE_SMS_TRANSFER_CANDIDATES } from '../migrations/009_remove_sms_transfer_candidates';
import { MIGRATION_010_SMS_FINGERPRINT_DEDUP } from '../migrations/010_sms_fingerprint_dedup';
import { MIGRATION_011_DEFAULT_ACCOUNT_AND_CREDIT_CARD } from '../migrations/011_default_account_and_credit_card';
import { MIGRATION_012_PENDING_TRANSACTIONS } from '../migrations/012_pending_transactions';

export const CURRENT_SCHEMA_VERSION = schemaConfig.version;

interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const MIGRATIONS: readonly Migration[] = [
  { version: 1, name: '001_core_finance', sql: MIGRATION_001_CORE_FINANCE },
  { version: 2, name: '002_transactions_and_loans', sql: MIGRATION_002_TRANSACTIONS_AND_LOANS },
  { version: 3, name: '003_investments', sql: MIGRATION_003_INVESTMENTS },
  { version: 4, name: '004_vault', sql: MIGRATION_004_VAULT },
  {
    version: 5,
    name: '005_individual_bank_accounts',
    sql: MIGRATION_005_INDIVIDUAL_BANK_ACCOUNTS,
  },
  {
    version: 6,
    name: '006_sms_transfer_matching',
    sql: MIGRATION_006_SMS_TRANSFER_MATCHING,
  },
  { version: 7, name: '007_loan_emi', sql: MIGRATION_007_LOAN_EMI },
  { version: 8, name: '008_vault_reminders', sql: MIGRATION_008_VAULT_REMINDERS },
  {
    version: 9,
    name: '009_remove_sms_transfer_candidates',
    sql: MIGRATION_009_REMOVE_SMS_TRANSFER_CANDIDATES,
  },
  { version: 10, name: '010_sms_fingerprint_dedup', sql: MIGRATION_010_SMS_FINGERPRINT_DEDUP },
  {
    version: 11,
    name: '011_default_account_and_credit_card',
    sql: MIGRATION_011_DEFAULT_ACCOUNT_AND_CREDIT_CARD,
  },
  { version: 12, name: '012_pending_transactions', sql: MIGRATION_012_PENDING_TRANSACTIONS },
];

/**
 * Migration orchestrator for Paisa / Khisafe.
 * Applies modular migrations in deterministic version order up to CURRENT_SCHEMA_VERSION.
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
