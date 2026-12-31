import { describe, expect, it } from '@jest/globals';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import type { DbClient } from '../src/core/database/connection/adapter';
import {
  CURRENT_SCHEMA_VERSION,
  MIGRATIONS,
  migrate,
} from '../src/core/database/initialization/migrate';
import schemaConfig from '../src/core/database/schemaVersion.json';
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
    'institution_code',
    'institution_name',
    'last_four_digits',
    'billing_cycle_closing_day',
    'payment_due_day',
    'advance_reminder_enabled',
    'reminder_days_before',
    'due_date_reminder_enabled',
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
    'linked_transaction_id',
    'created_at',
    'updated_at',
    'local_time',
    'transaction_datetime',
    'source_fingerprint',
    'reference_hmac',
    'dedupe_key',
  ],
  pending_transactions: [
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
    'institution_code',
    'source',
    'reference_hmac',
    'dedupe_key',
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
    'emi_entry_id',
    'created_at',
  ],
  loan_activities: [
    'id',
    'loan_id',
    'kind',
    'amount_paise',
    'local_date',
    'note',
    'account_id',
    'created_at',
  ],
  loan_emi_schedules: [
    'id',
    'loan_id',
    'amount_paise',
    'frequency',
    'start_date',
    'next_due_date',
    'on_day_notification',
    'advance_notification',
    'advance_days',
    'is_active',
    'generated_through',
    'created_at',
    'updated_at',
  ],
  loan_emi_entries: [
    'id',
    'loan_id',
    'schedule_id',
    'stable_key',
    'scheduled_date',
    'amount_paise',
    'instalment_count',
    'period_start_date',
    'period_end_date',
    'is_consolidated',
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
  vault_categories: ['id', 'name', 'created_at', 'updated_at'],
  vault_items: [
    'id',
    'type',
    'title',
    'category_id',
    'is_archived',
    'is_deleted',
    'deleted_at',
    'created_at',
    'updated_at',
  ],
  vault_item_data: [
    'id',
    'item_id',
    'field_key',
    'ciphertext',
    'iv',
    'auth_tag',
    'key_version',
    'algorithm',
    'created_at',
    'updated_at',
  ],
  vault_key_metadata: [
    'version',
    'wrapped_dek',
    'wrapping_algorithm',
    'wrapping_iv',
    'wrapping_tag',
    'created_at',
    'status',
  ],
  vault_settings: ['key', 'value', 'created_at', 'updated_at'],
  app_operational_state: ['key', 'value', 'updated_at'],
  gmail_message_retry_state: [
    'connection_id',
    'message_id',
    'reason',
    'status',
    'attempts',
    'first_seen_at',
    'last_attempt_at',
    'next_eligible_at',
    'parser_version',
    'internal_date_ms',
  ],
  transaction_fingerprints: ['fingerprint', 'kind', 'transaction_id', 'created_at'],
  pending_transaction_fingerprints: ['fingerprint', 'pending_transaction_id', 'created_at'],
  pending_transaction_sources: ['pending_transaction_id', 'source', 'created_at'],
};

const EXPECTED_INDEX_COLUMNS: Record<string, string[]> = {
  idx_accounts_institution_code: ['institution_code'],
  idx_transactions_date: ['local_date'],
  idx_transactions_type: ['type'],
  idx_transactions_account: ['account_id'],
  idx_transactions_category: ['category_id'],
  idx_transactions_linked: ['linked_transaction_id'],
  idx_transactions_account_date: ['account_id', 'local_date'],
  idx_transactions_date_created: ['local_date', 'created_at'],
  idx_transactions_datetime: ['transaction_datetime', 'created_at'],
  idx_pending_transactions_status_date: ['status', 'local_date'],
  idx_pending_transactions_review_order: ['status', 'local_date', 'created_at'],
  idx_pending_transactions_datetime: ['status', 'transaction_datetime', 'created_at'],
  idx_pending_transactions_source: ['source', 'status', 'created_at'],
  idx_pending_transactions_dedupe_key: ['dedupe_key'],
  idx_transactions_source_fingerprint: ['source_fingerprint'],
  idx_transactions_dedupe_key: ['dedupe_key'],
  idx_custom_sms_rules_enabled_priority: ['is_enabled', 'priority'],
  idx_loan_repayments_loan: ['loan_id'],
  idx_repayments_date: ['local_date'],
  idx_loan_repayments_emi: ['emi_entry_id'],
  idx_loan_activities_loan: ['loan_id', 'local_date', 'created_at'],
  idx_loan_emi_schedules_due: ['is_active', 'next_due_date'],
  idx_loan_emi_entries_loan: ['loan_id', 'scheduled_date', 'created_at'],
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
  idx_vault_categories_name: ['name'],
  idx_vault_items_type: ['type'],
  idx_vault_items_category: ['category_id'],
  idx_vault_items_updated: ['updated_at'],
  idx_vault_items_active: ['is_deleted', 'is_archived', 'updated_at'],
  idx_vault_item_data_item: ['item_id'],
  idx_vault_key_metadata_status: ['status'],
  idx_transactions_reference_hmac: ['reference_hmac'],
  idx_pending_transactions_reference_hmac: ['reference_hmac'],
  idx_pending_transactions_status_created: ['status', 'created_at'],
  idx_pending_transactions_linked_tx: ['linked_transaction_id'],
  idx_pending_transactions_tx_id: ['transaction_id'],
  idx_transactions_counterparty_account: ['counterparty_account_id'],
  idx_transactions_type_amount_date: ['type', 'amount_paise', 'local_date'],
  idx_pending_transactions_match: ['status', 'suggested_type', 'amount_paise', 'local_date'],
  idx_gmail_retry_connection_status: ['connection_id', 'status'],
  idx_gmail_retry_connection_eligible: ['connection_id', 'status', 'next_eligible_at'],
  idx_transaction_fingerprints_tx: ['transaction_id'],
  idx_pending_tx_fingerprints_pending: ['pending_transaction_id'],
};

async function tableExists(db: DbClient, table: string): Promise<boolean> {
  const row = await db.get<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
    [table],
  );
  return Boolean(row);
}

describe('canonical modular migration database initialization', () => {
  it('enforces consolidated initial schema with performance indexes at version 1', () => {
    expect(MIGRATIONS).toHaveLength(1);
    expect(CURRENT_SCHEMA_VERSION).toBe(1);
    expect(schemaConfig.version).toBe(1);
    expect(MIGRATIONS.map((m) => m.version)).toEqual([1]);
  });

  it('enforces transaction-level source fingerprint uniqueness on the fresh schema', async () => {
    const db = await createSqlJsClient();
    await migrate(db);

    const timestamp = '2026-01-01T00:00:00.000Z';
    await db.run(
      `INSERT INTO transactions (
         id, type, amount_paise, local_date, created_at, updated_at, source_fingerprint
       ) VALUES ('confirmed-tx', 'expense', 100, '2026-01-01', ?, ?, 'source-unique-fp')`,
      [timestamp, timestamp],
    );
    await expect(
      db.run(
        `INSERT INTO transactions (
           id, type, amount_paise, local_date, created_at, updated_at, source_fingerprint
         ) VALUES ('duplicate-tx', 'expense', 100, '2026-01-01', ?, ?, 'source-unique-fp')`,
        [timestamp, timestamp],
      ),
    ).rejects.toThrow();
  });

  it('exports unified identity fields without legacy SMS fingerprint columns in backups', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await db.run(
      `INSERT INTO transactions (
         id, type, amount_paise, local_date, created_at, updated_at,
         source_fingerprint, reference_hmac, dedupe_key
       ) VALUES ('sms-tx', 'expense', 100, '2026-01-01', ?, ?, 'source-fp', 'ref-hmac', 'ref:ref-hmac')`,
      ['2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'],
    );

    const backup = await createBackup(db);

    expect(backup.data.transactions).toHaveLength(1);
    expect(backup.data.transactions[0]).toMatchObject({
      source_fingerprint: 'source-fp',
      reference_hmac: 'ref-hmac',
      dedupe_key: 'ref:ref-hmac',
    });
    expect(backup.data.transactions[0]).not.toHaveProperty('sms_fingerprint');
    expect(backup.data.transactions[0]).not.toHaveProperty('sms_reference_hash');
    expect(backup.data.transactions[0]).not.toHaveProperty('loan_id');
  });

  it('creates every table and all current schema columns on a fresh database', async () => {
    const db = await createSqlJsClient();
    await migrate(db);

    expect(CURRENT_SCHEMA_VERSION).toBe(1);
    const userVersionRow = await db.get<{ user_version: number }>('PRAGMA user_version');
    expect(userVersionRow?.user_version).toBe(1);

    const tables = await db.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table'",
    );
    const tableNames = new Set(tables.map(({ name }) => name));
    expect(tableNames).toEqual(new Set(Object.keys(EXPECTED_COLUMNS)));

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
      expect.arrayContaining(['category_id', 'account_id', 'counterparty_account_id']),
    );
    expect(transactionForeignKeys.map(({ from }) => from)).not.toContain('loan_id');
  });

  it('creates each existing and Vault index with its original column order', async () => {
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

  it('initializes canonical schema and is idempotent on repeat execution', async () => {
    const db = await createSqlJsClient();
    await migrate(db);

    const firstTables = await db.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    );
    const firstIndexes = await db.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL ORDER BY name",
    );

    await migrate(db);

    const userVersion = await db.get<{ user_version: number }>('PRAGMA user_version');
    expect(userVersion?.user_version).toBe(1);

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

  it('serializes concurrent initialization attempts', async () => {
    const db = await createSqlJsClient();

    await Promise.all([migrate(db), migrate(db)]);

    const userVersion = await db.get<{ user_version: number }>('PRAGMA user_version');
    expect(userVersion?.user_version).toBe(1);
    expect(await tableExists(db, 'fixed_deposits')).toBe(true);
    expect(await tableExists(db, 'vault_items')).toBe(true);
  });

  it('reports the canonical version to readiness and exports it in backups', async () => {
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

    expect(CURRENT_SCHEMA_VERSION).toBe(1);
    expect(readyVersions).toEqual([1]);
    expect(backup.schemaVersion).toBe(1);
  });
});
