import { describe, expect, it } from '@jest/globals';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import type { DbClient } from '../src/core/database/connection/adapter';
import { CURRENT_SCHEMA_VERSION, migrate } from '../src/core/database/initialization/migrate';
import { createBackup } from '../src/services/backup/backup';
import { initializeWithReadiness } from '../src/core/database/connection/databaseReadiness';

const EXPECTED_COLUMNS: Record<string, string[]> = {
  accounts: [
    'id',
    'name',
    'type',
    'opening_balance_paise',
    'credit_limit_paise',
    'is_archived',
    'created_at',
    'updated_at',
  ],
  categories: [
    'id',
    'name',
    'kind',
    'icon',
    'color',
    'is_archived',
    'sort_order',
    'created_at',
    'updated_at',
  ],
  app_settings: ['key', 'value'],
  transactions: [
    'id',
    'type',
    'amount_paise',
    'category_id',
    'account_id',
    'counterparty_account_id',
    'payment_method',
    'local_date',
    'note',
    'merchant',
    'loan_id',
    'linked_transaction_id',
    'created_at',
    'updated_at',
    'local_time',
    'transaction_datetime',
  ],
  pending_sms_transactions: [
    'id',
    'fingerprint',
    'reference_id',
    'masked_account',
    'suggested_type',
    'amount_paise',
    'local_date',
    'local_time',
    'transaction_datetime',
    'merchant',
    'payment_method',
    'confidence',
    'category_id',
    'account_id',
    'counterparty_account_id',
    'linked_transaction_id',
    'status',
    'transaction_id',
    'created_at',
    'updated_at',
  ],
  custom_sms_rules: [
    'id',
    'name',
    'keyword',
    'match_type',
    'category_id',
    'transaction_type',
    'priority',
    'is_enabled',
    'created_at',
    'updated_at',
  ],
  loans: [
    'id',
    'direction',
    'person_name',
    'principal_paise',
    'local_date',
    'due_date',
    'account_id',
    'notes',
    'created_at',
    'updated_at',
    'is_settled',
  ],
  loan_repayments: [
    'id',
    'loan_id',
    'amount_paise',
    'local_date',
    'account_id',
    'note',
    'transaction_id',
    'created_at',
  ],
  monthly_budgets: ['id', 'category_id', 'year_month', 'amount_paise', 'created_at', 'updated_at'],
  recurring_transactions: [
    'id',
    'type',
    'amount_paise',
    'category_id',
    'account_id',
    'payment_method',
    'frequency',
    'next_due_date',
    'notes',
    'is_active',
    'last_notified_date',
    'created_at',
    'updated_at',
  ],
  fixed_deposits: [
    'id',
    'bank_name',
    'principal_paise',
    'interest_rate',
    'start_date',
    'tenure_years',
    'tenure_months',
    'tenure_days',
    'maturity_date',
    'payout_type',
    'compounding_frequency',
    'created_at',
    'updated_at',
    'closure_date',
    'closure_interest_rate',
    'closure_penalty_paise',
    'closure_actual_amount_paise',
    'closure_estimated_amount_paise',
    'closure_accrued_interest_paise',
    'closure_paid_interest_paise',
    'closure_notes',
    'reinvested_to_id',
    'reinvested_from_id',
    'reinvested_amount_paise',
    'retained_proceeds_paise',
    'notes',
  ],
  investment_modules: ['module', 'created_at'],
  recurring_deposits: [
    'id',
    'bank_name',
    'instalment_paise',
    'instalment_frequency',
    'interest_rate',
    'start_date',
    'tenure_years',
    'tenure_months',
    'tenure_days',
    'maturity_date',
    'compounding_frequency',
    'notifications_enabled',
    'closure_date',
    'schedule_generated_through',
    'created_at',
    'updated_at',
    'notes',
    'is_paused',
  ],
  recurring_deposit_transactions: [
    'id',
    'rd_id',
    'amount_paise',
    'local_date',
    'scheduled_date',
    'created_at',
  ],
  recurring_deposit_pending: ['id', 'rd_id', 'scheduled_date', 'amount_paise', 'created_at'],
  investment_activities: [
    'id',
    'module',
    'investment_id',
    'ref_id',
    'action',
    'title',
    'amount_paise',
    'activity_date',
    'created_at',
  ],
  mutual_funds: [
    'id',
    'name',
    'category',
    'investment_type',
    'start_date',
    'initial_amount_paise',
    'current_value_paise',
    'valuation_date',
    'notes',
    'status',
    'closure_date',
    'created_at',
    'updated_at',
  ],
  mf_transactions: [
    'id',
    'mf_id',
    'amount_paise',
    'transaction_date',
    'transaction_type',
    'notes',
    'source',
    'historical_installment_count',
    'historical_period_start',
    'historical_period_end',
    'created_at',
    'updated_at',
  ],
  mf_recurring_schedules: [
    'id',
    'mf_id',
    'amount_paise',
    'frequency',
    'start_date',
    'end_date',
    'next_due_date',
    'status',
    'reminder_enabled',
    'schedule_generated_through',
    'created_at',
    'updated_at',
  ],
  mf_pending_entries: [
    'id',
    'mf_id',
    'recurring_schedule_id',
    'amount_paise',
    'scheduled_date',
    'status',
    'created_at',
    'updated_at',
  ],
  mf_valuations: [
    'id',
    'mf_id',
    'current_value_paise',
    'total_invested_paise',
    'valuation_date',
    'created_at',
  ],
};

const EXPECTED_INDEX_COLUMNS: Record<string, string[]> = {
  idx_transactions_date: ['local_date'],
  idx_transactions_type: ['type'],
  idx_transactions_account: ['account_id'],
  idx_transactions_category: ['category_id'],
  idx_transactions_loan: ['loan_id'],
  idx_transactions_linked: ['linked_transaction_id'],
  idx_transactions_account_date: ['account_id', 'local_date'],
  idx_transactions_date_created: ['local_date', 'created_at'],
  idx_transactions_datetime: ['transaction_datetime', 'created_at'],
  idx_pending_sms_status_date: ['status', 'local_date'],
  idx_pending_sms_review_order: ['status', 'local_date', 'created_at'],
  idx_pending_sms_datetime: ['status', 'transaction_datetime', 'created_at'],
  idx_custom_sms_rules_enabled_priority: ['is_enabled', 'priority'],
  idx_loan_repayments_loan: ['loan_id'],
  idx_repayments_date: ['local_date'],
  idx_budgets_month: ['year_month'],
  idx_recurring_due: ['is_active', 'next_due_date'],
  idx_fixed_deposits_maturity: ['maturity_date', 'created_at'],
  idx_rd_transactions_rd: ['rd_id', 'local_date'],
  idx_rd_pending_rd: ['rd_id', 'scheduled_date'],
  idx_mf_transactions_mf: ['mf_id', 'transaction_date'],
  idx_mf_schedules_mf: ['mf_id'],
  idx_mf_pending_mf: ['mf_id', 'scheduled_date'],
  idx_mf_valuations_mf: ['mf_id', 'valuation_date', 'created_at'],
  idx_investment_activities_date: ['activity_date', 'created_at'],
  idx_investment_activities_investment: ['investment_id'],
};

async function tableExists(db: DbClient, table: string): Promise<boolean> {
  const row = await db.get<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
    [table],
  );
  return Boolean(row);
}

describe('consolidated SQLite migrations', () => {
  it('adds RD notes and pause state to existing version 7 records', async () => {
    const db = await createSqlJsClient();
    await db.exec(`
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
      INSERT INTO schema_migrations VALUES
        (1, ''), (2, ''), (3, ''), (4, ''), (5, ''), (6, ''), (7, '');
      CREATE TABLE recurring_deposits (id TEXT PRIMARY KEY, bank_name TEXT NOT NULL);
      INSERT INTO recurring_deposits VALUES ('legacy', 'Bank');
    `);
    await migrate(db);
    expect(await db.get('SELECT * FROM recurring_deposits WHERE id = ?', ['legacy'])).toEqual({
      id: 'legacy',
      bank_name: 'Bank',
      notes: null,
      is_paused: 0,
    });
  });

  it('creates every table and all current schema columns on a fresh database', async () => {
    const db = await createSqlJsClient();
    await migrate(db);

    expect(CURRENT_SCHEMA_VERSION).toBe(9);
    const tables = await db.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table'",
    );
    const tableNames = new Set(tables.map(({ name }) => name));
    expect(tableNames).toEqual(new Set(['schema_migrations', ...Object.keys(EXPECTED_COLUMNS)]));

    for (const [table, expectedColumns] of Object.entries(EXPECTED_COLUMNS)) {
      const columns = await db.all<{ name: string }>(`PRAGMA table_info(${table})`);
      expect(columns.map(({ name }) => name)).toEqual(expectedColumns);
    }

    const fixedDepositColumns = new Set(
      (await db.all<{ name: string }>('PRAGMA table_info(fixed_deposits)')).map(({ name }) => name),
    );
    for (const column of [
      'closure_date',
      'closure_interest_rate',
      'closure_penalty_paise',
      'closure_actual_amount_paise',
      'closure_estimated_amount_paise',
      'closure_accrued_interest_paise',
      'closure_paid_interest_paise',
      'closure_notes',
      'reinvested_to_id',
      'reinvested_from_id',
      'reinvested_amount_paise',
      'retained_proceeds_paise',
      'notes',
    ]) {
      expect(fixedDepositColumns).toContain(column);
    }

    expect(await db.get<{ foreign_keys: number }>('PRAGMA foreign_keys')).toEqual({
      foreign_keys: 1,
    });
    const transactionForeignKeys = await db.all<{ from: string }>(
      'PRAGMA foreign_key_list(transactions)',
    );
    expect(transactionForeignKeys.map(({ from }) => from)).toEqual(
      expect.arrayContaining(['category_id', 'account_id', 'counterparty_account_id', 'loan_id']),
    );
  });

  it('creates each existing index with its original column order', async () => {
    const db = await createSqlJsClient();
    await migrate(db);

    const indexRows = await db.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL",
    );
    const indexNames = new Set(indexRows.map(({ name }) => name));
    expect(indexNames).toEqual(new Set(Object.keys(EXPECTED_INDEX_COLUMNS)));

    for (const [index, expectedColumns] of Object.entries(EXPECTED_INDEX_COLUMNS)) {
      const columns = await db.all<{ name: string }>(`PRAGMA index_info(${index})`);
      expect(columns.map(({ name }) => name)).toEqual(expectedColumns);
    }
  });

  it('records migrations 1 through 8 and is idempotent on a second run', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    const firstTables = await db.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    );
    const firstIndexes = await db.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL ORDER BY name",
    );

    await migrate(db);

    expect(
      await db.all<{ version: number }>('SELECT version FROM schema_migrations ORDER BY version'),
    ).toEqual([
      { version: 1 },
      { version: 2 },
      { version: 3 },
      { version: 4 },
      { version: 5 },
      { version: 6 },
      { version: 7 },
      { version: 8 },
      { version: 9 },
    ]);
    expect(
      await db.all<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
      ),
    ).toEqual(firstTables);
    expect(
      await db.all<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL ORDER BY name",
      ),
    ).toEqual(firstIndexes);
  });

  it('serializes concurrent migration attempts without duplicate version records', async () => {
    const db = await createSqlJsClient();

    await Promise.all([migrate(db), migrate(db)]);

    expect(
      await db.all<{ version: number }>('SELECT version FROM schema_migrations ORDER BY version'),
    ).toEqual([
      { version: 1 },
      { version: 2 },
      { version: 3 },
      { version: 4 },
      { version: 5 },
      { version: 6 },
      { version: 7 },
      { version: 8 },
      { version: 9 },
    ]);
    expect(await tableExists(db, 'fixed_deposits')).toBe(true);
  });

  it('rolls back a migration schema change if its version record cannot be inserted', async () => {
    const db = await createSqlJsClient();
    await db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY NOT NULL)');

    await expect(migrate(db)).rejects.toThrow();

    expect(await tableExists(db, 'accounts')).toBe(false);
    expect(
      await db.get<{ version: number }>('SELECT version FROM schema_migrations WHERE version = 1'),
    ).toBeUndefined();
  });

  it('reports the current version to readiness and exports it in backups', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    const readyVersions: number[] = [];

    await initializeWithReadiness(
      async () => undefined,
      async () => CURRENT_SCHEMA_VERSION,
      async (version) => {
        readyVersions.push(version);
      },
    );
    const backup = await createBackup(db);

    expect(CURRENT_SCHEMA_VERSION).toBe(9);
    expect(readyVersions).toEqual([9]);
    expect(backup.schemaVersion).toBe(9);
  });
});
