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
    'sms_fingerprint',
    'sms_reference_hash',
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
    'sms_reference_hash',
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
    'transaction_id',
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
    'legacy_transaction_id',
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
};

const EXPECTED_INDEX_COLUMNS: Record<string, string[]> = {
  idx_accounts_institution_code: ['institution_code'],
  idx_transactions_sms_fingerprint: ['sms_fingerprint'],
  idx_transactions_date: ['local_date'],
  idx_transactions_type: ['type'],
  idx_transactions_account: ['account_id'],
  idx_transactions_category: ['category_id'],
  idx_transactions_loan: ['loan_id'],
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
};

async function tableExists(db: DbClient, table: string): Promise<boolean> {
  const row = await db.get<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
    [table],
  );
  return Boolean(row);
}

describe('canonical modular migration database initialization', () => {
  it('enforces canonical migrations in strictly ascending version order', () => {
    expect(MIGRATIONS.length).toBeLessThanOrEqual(12);
    expect(MIGRATIONS).toHaveLength(12);
    expect(CURRENT_SCHEMA_VERSION).toBe(12);
    expect(schemaConfig.version).toBe(12);
    expect(MIGRATIONS.map((m) => m.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });

  it('backfills finalized SMS fingerprints and enforces transaction-level uniqueness', async () => {
    const db = await createSqlJsClient();
    for (const migration of MIGRATIONS.filter((item) => item.version <= 9)) {
      await db.exec(migration.sql, `legacy_${migration.version}`);
    }
    await db.exec('PRAGMA user_version = 9', 'legacy_version');

    const timestamp = '2026-01-01T00:00:00.000Z';
    await db.run(
      `INSERT INTO transactions (id, type, amount_paise, local_date, created_at, updated_at)
       VALUES ('confirmed-tx', 'expense', 100, '2026-01-01', ?, ?),
              ('auto-added-tx', 'expense', 100, '2026-01-01', ?, ?)`,
      [timestamp, timestamp, timestamp, timestamp],
    );
    await db.run(
      `INSERT INTO pending_sms_transactions (
         id, fingerprint, suggested_type, amount_paise, local_date, confidence,
         status, transaction_id, created_at, updated_at
       ) VALUES ('legacy-pending', 'legacy-confirmed-fingerprint', 'expense', 100,
                 '2026-01-01', 90, 'confirmed', 'confirmed-tx', ?, ?)`,
      [timestamp, timestamp],
    );
    await db.run(
      `INSERT INTO app_settings (key, value)
       VALUES ('sms_auto_added_fingerprint:legacy-auto-fingerprint', 'auto-added-tx')`,
    );

    await migrate(db);

    expect(
      await db.all<{ id: string; sms_fingerprint: string | null }>(
        `SELECT id, sms_fingerprint FROM transactions ORDER BY id`,
      ),
    ).toEqual([
      { id: 'auto-added-tx', sms_fingerprint: 'legacy-auto-fingerprint' },
      { id: 'confirmed-tx', sms_fingerprint: 'legacy-confirmed-fingerprint' },
    ]);
    await expect(
      db.run(
        `INSERT INTO transactions (
           id, type, amount_paise, local_date, created_at, updated_at, sms_fingerprint
         ) VALUES ('duplicate-tx', 'expense', 100, '2026-01-01', ?, ?, ?)`,
        [timestamp, timestamp, 'legacy-confirmed-fingerprint'],
      ),
    ).rejects.toThrow();
  });

  it('does not export SMS fingerprints or reference hashes in transaction backups', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await db.run(
      `INSERT INTO transactions (
         id, type, amount_paise, local_date, created_at, updated_at,
         sms_fingerprint, sms_reference_hash
       ) VALUES ('sms-tx', 'expense', 100, '2026-01-01', ?, ?, 'sms-fingerprint', 'ref-hash')`,
      ['2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'],
    );

    const backup = await createBackup(db);

    expect(backup.data.transactions).toHaveLength(1);
    expect(backup.data.transactions[0]).toMatchObject({
      sms_fingerprint: 'sms-fingerprint',
      sms_reference_hash: 'ref-hash',
    });
  });

  it('creates every table and all current schema columns on a fresh database', async () => {
    const db = await createSqlJsClient();
    await migrate(db);

    expect(CURRENT_SCHEMA_VERSION).toBe(12);
    const userVersionRow = await db.get<{ user_version: number }>('PRAGMA user_version');
    expect(userVersionRow?.user_version).toBe(12);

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
      expect.arrayContaining(['category_id', 'account_id', 'counterparty_account_id', 'loan_id']),
    );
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
    expect(userVersion?.user_version).toBe(12);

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

  it('upgrades version 6 loan history without deleting legacy rows', async () => {
    const db = await createSqlJsClient();
    for (const migration of MIGRATIONS.filter((item) => item.version <= 6)) {
      await db.exec(migration.sql, `legacy_${migration.version}`);
    }
    await db.exec('PRAGMA user_version = 6', 'legacy_version');
    const timestamp = '2026-01-01T00:00:00.000Z';
    await db.run(
      `INSERT INTO accounts (id, name, type, opening_balance_paise, is_archived, created_at, updated_at)
       VALUES ('legacy-account', 'Cash', 'cash', 0, 0, ?, ?)`,
      [timestamp, timestamp],
    );
    await db.run(
      `INSERT INTO loans (
        id, direction, person_name, principal_paise, local_date, account_id, created_at, updated_at
      ) VALUES ('legacy-loan', 'lent', 'Legacy person', 100000, '2026-01-01', 'legacy-account', ?, ?)`,
      [timestamp, timestamp],
    );
    await db.run(
      `INSERT INTO transactions (
        id, type, amount_paise, account_id, local_date, note, loan_id, created_at, updated_at
      ) VALUES ('legacy-loan-tx', 'loan_given', 100000, 'legacy-account', '2026-01-01',
        'Legacy loan', 'legacy-loan', ?, ?)`,
      [timestamp, timestamp],
    );
    await db.run(
      `INSERT INTO loan_repayments (
        id, loan_id, amount_paise, local_date, account_id, transaction_id, created_at
      ) VALUES ('legacy-repayment', 'legacy-loan', 10000, '2026-01-02', 'legacy-account',
        'legacy-loan-tx', ?)`,
      [timestamp],
    );

    await migrate(db);

    expect(
      await db.get('SELECT transaction_id FROM loan_repayments WHERE id = ?', ['legacy-repayment']),
    ).toEqual({ transaction_id: 'legacy-loan-tx' });
    expect(
      await db.get('SELECT loan_id, amount_paise FROM transactions WHERE id = ?', [
        'legacy-loan-tx',
      ]),
    ).toEqual({ loan_id: 'legacy-loan', amount_paise: 100000 });
  });

  it('upgrades Vault schema to REMINDER without losing encrypted data', async () => {
    const db = await createSqlJsClient();
    for (const migration of MIGRATIONS.filter((item) => item.version <= 7)) {
      await db.exec(migration.sql, `legacy_${migration.version}`);
    }
    await db.exec('PRAGMA user_version = 7', 'legacy_version');
    const timestamp = '2026-01-01T00:00:00.000Z';
    await db.run(
      `INSERT INTO vault_items (
        id, type, title, category_id, is_archived, is_deleted, created_at, updated_at
      ) VALUES ('legacy-note', 'NOTE', 'Note', NULL, 0, 0, ?, ?)`,
      [timestamp, timestamp],
    );
    await db.run(
      `INSERT INTO vault_item_data (
        id, item_id, field_key, ciphertext, iv, auth_tag, key_version, algorithm, created_at, updated_at
      ) VALUES ('legacy-data', 'legacy-note', 'content', 'cipher', 'iv', 'tag', 1, 'AES-256-GCM', ?, ?)`,
      [timestamp, timestamp],
    );

    await migrate(db);
    await db.run(
      `INSERT INTO vault_items (
        id, type, title, category_id, is_archived, is_deleted, created_at, updated_at
      ) VALUES ('reminder', 'REMINDER', 'Reminder', NULL, 0, 0, ?, ?)`,
      [timestamp, timestamp],
    );
    expect(
      await db.get('SELECT item_id, field_key, ciphertext FROM vault_item_data WHERE id = ?', [
        'legacy-data',
      ]),
    ).toEqual({ item_id: 'legacy-note', field_key: 'content', ciphertext: 'cipher' });
    expect(await db.get('SELECT type FROM vault_items WHERE id = ?', ['reminder'])).toEqual({
      type: 'REMINDER',
    });
  });

  it('removes transfer-candidate schema while preserving pending SMS on an existing install', async () => {
    const db = await createSqlJsClient();
    for (const migration of MIGRATIONS.filter((item) => item.version <= 8)) {
      await db.exec(migration.sql, `legacy_${migration.version}`);
    }
    await db.exec('PRAGMA user_version = 8', 'legacy_version');

    const timestamp = '2026-01-01T00:00:00.000Z';
    await db.run(
      `INSERT INTO accounts (id, name, type, opening_balance_paise, is_archived, created_at, updated_at)
         VALUES ('sms-account', 'Bank', 'bank', 0, 0, ?, ?),
                ('other-account', 'Other Bank', 'bank', 0, 0, ?, ?)`,
      [timestamp, timestamp, timestamp, timestamp],
    );
    await db.run(
      `INSERT INTO pending_sms_transactions (
          id, fingerprint, suggested_type, amount_paise, local_date, confidence, account_id,
          status, created_at, updated_at, received_at_ms, reference_hash, institution_code
        ) VALUES (
          'sms-pending', 'sms-fingerprint', 'refund', 2500, '2026-01-01', 90, 'sms-account',
          'pending', ?, ?, 1767225600000, 'utr-hash', 'HDFC'
        )`,
      [timestamp, timestamp],
    );
    await db.run(
      `INSERT INTO sms_transfer_candidates (
          id, debit_pending_sms_id, credit_pending_sms_id, source_account_id,
          destination_account_id, amount_paise, utr_status, status, created_at, updated_at
        ) VALUES (
          'candidate', 'sms-pending', 'sms-pending', 'sms-account', 'other-account',
          2500, 'unverified', 'pending', ?, ?
        )`,
      [timestamp, timestamp],
    );

    await migrate(db);

    expect(await tableExists(db, 'sms_transfer_candidates')).toBe(false);
    expect(
      await db.get(
        `SELECT id, fingerprint, suggested_type, amount_paise, status, institution_code,
                source, dedupe_key
           FROM pending_transactions WHERE id = 'sms-pending'`,
      ),
    ).toEqual({
      id: 'sms-pending',
      fingerprint: 'sms-fingerprint',
      suggested_type: 'refund',
      amount_paise: 2500,
      status: 'pending',
      institution_code: 'HDFC',
      source: 'sms',
      dedupe_key: 'legacy:sms-fingerprint',
    });
    const pendingColumns = await db.all<{ name: string }>(
      'PRAGMA table_info(pending_transactions)',
    );
    const pendingColumnNames = pendingColumns.map(({ name }) => name);
    expect(pendingColumnNames).not.toContain('received_at_ms');
    expect(pendingColumnNames).not.toContain('reference_hash');
    const retiredIndexes = await db.all<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type = 'index'
         AND name IN (
           'idx_pending_sms_transfer_match',
           'idx_sms_transfer_candidates_status',
           'idx_sms_transfer_active_debit',
           'idx_sms_transfer_active_credit'
         )`,
    );
    expect(retiredIndexes).toHaveLength(0);
    expect(await db.get<{ user_version: number }>('PRAGMA user_version')).toEqual({
      user_version: 12,
    });
  });

  it('serializes concurrent initialization attempts', async () => {
    const db = await createSqlJsClient();

    await Promise.all([migrate(db), migrate(db)]);

    const userVersion = await db.get<{ user_version: number }>('PRAGMA user_version');
    expect(userVersion?.user_version).toBe(12);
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

    expect(CURRENT_SCHEMA_VERSION).toBe(12);
    expect(readyVersions).toEqual([12]);
    expect(backup.schemaVersion).toBe(12);
  });

  it('restores legacy finance backup while preserving Vault tables and Vault key metadata', async () => {
    const db = await createSqlJsClient();
    await migrate(db);

    // Populate a Vault item and key metadata before restore
    await db.run(
      `INSERT INTO vault_key_metadata (version, wrapped_dek, wrapping_algorithm, wrapping_iv, wrapping_tag, created_at, status)
       VALUES (1, 'wrapped-dek-data', 'AES-256-GCM', 'iv', 'tag', '2026-01-01', 'active')`,
    );
    await db.run(
      `INSERT INTO vault_items (id, type, title, is_archived, is_deleted, created_at, updated_at)
       VALUES ('v-1', 'NOTE', 'Secure Passwords', 0, 0, '2026-01-01', '2026-01-01')`,
    );

    // Simulate an older legacy finance backup (e.g. from schema version 9)
    const legacyBackup = {
      format: 'khisafe-backup' as const,
      version: 1,
      schemaVersion: 9,
      exportedAt: '2026-11-01T00:00:00Z',
      data: {
        accounts: [
          {
            id: 'acc-restored',
            name: 'Restored Bank',
            type: 'bank' as const,
            opening_balance_paise: 500000,
            credit_limit_paise: null,
            is_archived: 0 as const,
            created_at: '2026-11-01T00:00:00Z',
            updated_at: '2026-11-01T00:00:00Z',
          },
        ],
        categories: [
          {
            id: 'cat-restored',
            name: 'Restored Food',
            kind: 'expense' as const,
            icon: 'food',
            color: '#ff9800',
            is_archived: 0 as const,
            sort_order: 0,
            created_at: '2026-11-01T00:00:00Z',
            updated_at: '2026-11-01T00:00:00Z',
          },
        ],
        loans: [],
        transactions: [
          {
            id: 'tx-restored',
            type: 'expense' as const,
            amount_paise: 25000,
            category_id: 'cat-restored',
            account_id: 'acc-restored',
            counterparty_account_id: null,
            payment_method: 'upi' as const,
            local_date: '2026-11-02',
            note: 'Lunch',
            merchant: 'Cafe',
            loan_id: null,
            linked_transaction_id: null,
            created_at: '2026-11-02T00:00:00Z',
            updated_at: '2026-11-02T00:00:00Z',
            local_time: '12:30:00',
          },
        ],
        loan_repayments: [],
        monthly_budgets: [],
        recurring_transactions: [],
        app_settings: [{ key: 'theme_mode', value: 'dark' }],
      },
    };

    // Restore the backup
    const { restoreBackup } = await import('../src/services/backup/backup');
    await restoreBackup(db, legacyBackup);

    // Verify finance data was restored
    const restoredAcc = await db.get<{ name: string }>('SELECT name FROM accounts WHERE id = ?', [
      'acc-restored',
    ]);
    expect(restoredAcc?.name).toBe('Restored Bank');

    const restoredTx = await db.get<{ amount_paise: number; transaction_datetime: string | null }>(
      'SELECT amount_paise, transaction_datetime FROM transactions WHERE id = ?',
      ['tx-restored'],
    );
    expect(restoredTx?.amount_paise).toBe(25000);
    expect(restoredTx?.transaction_datetime).toBe('2026-11-02T12:30:00');

    // Verify Vault tables and key metadata were NOT deleted or modified by finance restore
    const vaultItem = await db.get<{ title: string }>(
      'SELECT title FROM vault_items WHERE id = ?',
      ['v-1'],
    );
    expect(vaultItem?.title).toBe('Secure Passwords');

    const vaultKey = await db.get<{ wrapped_dek: string }>(
      'SELECT wrapped_dek FROM vault_key_metadata WHERE version = 1',
    );
    expect(vaultKey?.wrapped_dek).toBe('wrapped-dek-data');

    // Verify PRAGMA user_version reflects the current schema
    const finalVersion = await db.get<{ user_version: number }>('PRAGMA user_version');
    expect(finalVersion?.user_version).toBe(12);
  });
});
