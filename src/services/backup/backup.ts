import type { DbClient } from '../../core/database/connection/adapter';
import { CURRENT_SCHEMA_VERSION } from '../../core/database/initialization/migrate';
import type {
  AccountRow,
  BudgetRow,
  CategoryRow,
  FixedDepositRow,
  LoanRepaymentRow,
  LoanRow,
  RecurringRow,
  TransactionRow,
} from '../../core/database/mappers';
import { notifyDataChanged } from '../../core/database/initialization/notify';
import { getAllSettingsMap } from '../../core/database/repositories/settings';
import { nowIso } from '../../shared/utils/dates';
import { ValidationError } from '../../shared/utils/validation';
import { clearDeferredSmsQueue } from '../../core/database/connection/databaseReadiness';
import { refreshWidgetAfterCommit } from '../../core/database/repositories/transactions';
import type {
  VaultCategoryRow,
  VaultItemRow,
  VaultItemDataRow,
  VaultKeyMetadataRow,
  VaultSettingRow,
} from '../../core/vault/types';
import { createId } from '../../shared/utils/ids';

export const BACKUP_FORMAT = 'khisafe-backup';
export const LEGACY_BACKUP_FORMAT = 'khisafe-backup';
export const BACKUP_VERSION = 1;

export type BackupPayload = {
  format: typeof BACKUP_FORMAT;
  version: number;
  schemaVersion: number;
  exportedAt: string;
  data: {
    accounts: AccountRow[];
    categories: CategoryRow[];
    loans: LoanRow[];
    transactions: TransactionRow[];
    loan_repayments: LoanRepaymentRow[];
    monthly_budgets: BudgetRow[];
    recurring_transactions: RecurringRow[];
    fixed_deposits?: FixedDepositRow[];
    investment_modules?: Record<string, unknown>[];
    recurring_deposits?: Record<string, unknown>[];
    recurring_deposit_transactions?: Record<string, unknown>[];
    recurring_deposit_pending?: Record<string, unknown>[];
    investment_activities?: Record<string, unknown>[];
    mutual_funds?: Record<string, unknown>[];
    mf_transactions?: Record<string, unknown>[];
    mf_recurring_schedules?: Record<string, unknown>[];
    mf_pending_entries?: Record<string, unknown>[];
    mf_valuations?: Record<string, unknown>[];
    vault_categories?: VaultCategoryRow[];
    vault_items?: VaultItemRow[];
    vault_item_data?: VaultItemDataRow[];
    vault_key_metadata?: VaultKeyMetadataRow[];
    vault_settings?: VaultSettingRow[];
    app_settings: { key: string; value: string }[];
  };
};

const INVESTMENT_TABLES = [
  'investment_modules',
  'recurring_deposits',
  'recurring_deposit_transactions',
  'recurring_deposit_pending',
  'mutual_funds',
  'mf_transactions',
  'mf_recurring_schedules',
  'mf_pending_entries',
  'mf_valuations',
  'investment_activities',
] as const;

const INVESTMENT_COLUMNS: Record<(typeof INVESTMENT_TABLES)[number], string[]> = {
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
    'notes',
    'is_paused',
    'created_at',
    'updated_at',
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
  mutual_funds: [
    'id',
    'name',
    'category',
    'investment_type',
    'start_date',
    'initial_amount_paise',
    'current_value_paise',
    'valuation_date',
    'status',
    'closure_date',
    'notes',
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
    'schedule_generated_through',
    'next_due_date',
    'reminder_enabled',
    'status',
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
};

const LEGACY_SETTING_KEYS: Record<string, string> = {
  loan_due_notifications_enabled: 'notifications_enabled',
  loan_due_reminder_time: 'notification_time',
};

export async function createBackup(db: DbClient): Promise<BackupPayload> {
  const settings = await getAllSettingsMap(db);
  delete settings.sms_detection_enabled;
  delete settings.sms_auto_add_transactions_enabled;
  for (const key of Object.keys(settings)) {
    if (key.startsWith('sms_auto_added_fingerprint:')) delete settings[key];
  }
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    schemaVersion: CURRENT_SCHEMA_VERSION,
    exportedAt: nowIso(),
    data: {
      accounts: await db.all<AccountRow>('SELECT * FROM accounts'),
      categories: await db.all<CategoryRow>('SELECT * FROM categories'),
      loans: await db.all<LoanRow>('SELECT * FROM loans'),
      transactions: await db.all<TransactionRow>('SELECT * FROM transactions'),
      loan_repayments: await db.all<LoanRepaymentRow>('SELECT * FROM loan_repayments'),
      monthly_budgets: await db.all<BudgetRow>('SELECT * FROM monthly_budgets'),
      recurring_transactions: await db.all<RecurringRow>('SELECT * FROM recurring_transactions'),
      fixed_deposits: await db.all<FixedDepositRow>('SELECT * FROM fixed_deposits'),
      investment_modules: await db.all('SELECT * FROM investment_modules'),
      recurring_deposits: await db.all('SELECT * FROM recurring_deposits'),
      recurring_deposit_transactions: await db.all('SELECT * FROM recurring_deposit_transactions'),
      recurring_deposit_pending: await db.all('SELECT * FROM recurring_deposit_pending'),
      mutual_funds: await db.all('SELECT * FROM mutual_funds'),
      mf_transactions: await db.all('SELECT * FROM mf_transactions'),
      mf_recurring_schedules: await db.all('SELECT * FROM mf_recurring_schedules'),
      mf_pending_entries: await db.all('SELECT * FROM mf_pending_entries'),
      mf_valuations: await db.all('SELECT * FROM mf_valuations'),
      investment_activities: await db.all('SELECT * FROM investment_activities'),
      vault_categories: await db.all<VaultCategoryRow>('SELECT * FROM vault_categories'),
      vault_items: await db.all<VaultItemRow>('SELECT * FROM vault_items'),
      vault_item_data: await db.all<VaultItemDataRow>('SELECT * FROM vault_item_data'),
      vault_key_metadata: await db.all<VaultKeyMetadataRow>('SELECT * FROM vault_key_metadata'),
      vault_settings: await db.all<VaultSettingRow>('SELECT * FROM vault_settings'),
      app_settings: Object.entries(settings).map(([key, value]) => ({ key, value })),
    },
  };
}

export function parseAndValidateBackup(raw: string): BackupPayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ValidationError('Backup file is not valid JSON');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new ValidationError('Backup file is empty or invalid');
  }
  const backup = parsed as BackupPayload;
  if (backup.format !== BACKUP_FORMAT) {
    throw new ValidationError('This file is not a Khisafe backup');
  }
  if (backup.version !== BACKUP_VERSION) {
    throw new ValidationError(`Unsupported backup version: ${String(backup.version)}`);
  }
  if (!backup.data) {
    throw new ValidationError('Backup is missing data');
  }
  const required = [
    'accounts',
    'categories',
    'loans',
    'transactions',
    'loan_repayments',
    'monthly_budgets',
    'recurring_transactions',
    'app_settings',
  ] as const;
  for (const key of required) {
    if (!Array.isArray(backup.data[key])) {
      throw new ValidationError(`Backup is missing ${key}`);
    }
  }
  if (backup.data.fixed_deposits !== undefined && !Array.isArray(backup.data.fixed_deposits)) {
    throw new ValidationError('Backup contains invalid fixed deposits');
  }
  backup.data.fixed_deposits ??= [];
  for (const key of INVESTMENT_TABLES) {
    if (backup.data[key] !== undefined && !Array.isArray(backup.data[key])) {
      throw new ValidationError(`Backup contains invalid ${key}`);
    }
    backup.data[key] ??= [];
  }
  if (backup.data.vault_categories !== undefined && !Array.isArray(backup.data.vault_categories)) {
    throw new ValidationError('Backup contains invalid vault categories');
  }

  if (backup.data.vault_items !== undefined && !Array.isArray(backup.data.vault_items)) {
    throw new ValidationError('Backup contains invalid vault items');
  }

  if (backup.data.vault_item_data !== undefined && !Array.isArray(backup.data.vault_item_data)) {
    throw new ValidationError('Backup contains invalid vault item data');
  }

  if (
    backup.data.vault_key_metadata !== undefined &&
    !Array.isArray(backup.data.vault_key_metadata)
  ) {
    throw new ValidationError('Backup contains invalid vault key metadata');
  }

  if (backup.data.vault_settings !== undefined && !Array.isArray(backup.data.vault_settings)) {
    throw new ValidationError('Backup contains invalid vault settings');
  }
  for (const account of backup.data.accounts) {
    if (!account.id || !account.name || !account.type) {
      throw new ValidationError('Backup contains an invalid account');
    }
    if (!Number.isInteger(account.opening_balance_paise)) {
      throw new ValidationError('Backup account balances must be integer paise');
    }
  }
  for (const tx of backup.data.transactions) {
    if (!tx.id || !tx.type || !Number.isInteger(tx.amount_paise) || tx.amount_paise <= 0) {
      throw new ValidationError('Backup contains an invalid transaction');
    }
  }
  return backup;
}

export async function restoreBackup(db: DbClient, backup: BackupPayload): Promise<void> {
  await db.withExclusiveTransaction(async (transactionDb) => {
    await transactionDb.run('DELETE FROM pending_sms_transactions');
    await transactionDb.run('DELETE FROM fixed_deposits');
    await transactionDb.run('DELETE FROM recurring_deposit_pending');
    await transactionDb.run('DELETE FROM recurring_deposit_transactions');
    await transactionDb.run('DELETE FROM recurring_deposits');
    await transactionDb.run('DELETE FROM mf_pending_entries');
    await transactionDb.run('DELETE FROM mf_recurring_schedules');
    await transactionDb.run('DELETE FROM mf_valuations');
    await transactionDb.run('DELETE FROM mf_transactions');
    await transactionDb.run('DELETE FROM mutual_funds');
    await transactionDb.run('DELETE FROM investment_activities');
    await transactionDb.run('DELETE FROM investment_modules');
    await transactionDb.run('DELETE FROM loan_repayments');
    await transactionDb.run('DELETE FROM recurring_transactions');
    await transactionDb.run('DELETE FROM monthly_budgets');
    await transactionDb.run('DELETE FROM transactions');
    await transactionDb.run('DELETE FROM loans');
    await transactionDb.run('DELETE FROM categories');
    await transactionDb.run('DELETE FROM accounts');
    await transactionDb.run('DELETE FROM app_settings');

    for (const row of backup.data.accounts) {
      await transactionDb.run(
        `INSERT INTO accounts (id, name, type, opening_balance_paise, credit_limit_paise, is_archived, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          row.id,
          row.name,
          row.type,
          row.opening_balance_paise,
          row.credit_limit_paise,
          row.is_archived,
          row.created_at,
          row.updated_at,
        ],
      );
    }
    for (const row of backup.data.categories) {
      await transactionDb.run(
        `INSERT INTO categories (id, name, kind, icon, color, is_archived, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          row.id,
          row.name,
          row.kind,
          row.icon,
          row.color,
          row.is_archived,
          row.sort_order,
          row.created_at,
          row.updated_at,
        ],
      );
    }
    for (const row of backup.data.loans) {
      await transactionDb.run(
        `INSERT INTO loans (id, direction, person_name, principal_paise, local_date, due_date, account_id, notes, created_at, updated_at, is_settled)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          row.id,
          row.direction,
          row.person_name,
          row.principal_paise,
          row.local_date,
          row.due_date,
          row.account_id,
          row.notes,
          row.created_at,
          row.updated_at,
          row.is_settled ?? 0,
        ],
      );
    }
    for (const row of backup.data.fixed_deposits ?? []) {
      await transactionDb.run(
        `INSERT INTO fixed_deposits (
          id, bank_name, principal_paise, interest_rate, start_date,
          tenure_years, tenure_months, tenure_days, maturity_date,
          payout_type, compounding_frequency, created_at, updated_at,
          closure_date, closure_interest_rate, closure_penalty_paise,
          closure_actual_amount_paise, closure_estimated_amount_paise,
          closure_accrued_interest_paise, closure_paid_interest_paise, closure_notes,
          reinvested_to_id, reinvested_from_id, reinvested_amount_paise,
          retained_proceeds_paise, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          row.id,
          row.bank_name,
          row.principal_paise,
          row.interest_rate,
          row.start_date,
          row.tenure_years,
          row.tenure_months,
          row.tenure_days,
          row.maturity_date,
          row.payout_type,
          row.compounding_frequency,
          row.created_at,
          row.updated_at,
          row.closure_date ?? null,
          row.closure_interest_rate ?? null,
          row.closure_penalty_paise ?? null,
          row.closure_actual_amount_paise ?? null,
          row.closure_estimated_amount_paise ?? null,
          row.closure_accrued_interest_paise ?? null,
          row.closure_paid_interest_paise ?? null,
          row.closure_notes ?? null,
          row.reinvested_to_id ?? null,
          row.reinvested_from_id ?? null,
          row.reinvested_amount_paise ?? null,
          row.retained_proceeds_paise ?? null,
          row.notes ?? null,
        ],
      );
    }
    for (const row of backup.data.transactions) {
      const canonicalDatetime =
        (row as unknown as { transaction_datetime?: string | null }).transaction_datetime ??
        (row.local_date
          ? `${row.local_date}T${row.local_time ? row.local_time.padStart(8, '0') : '00:00:00'}`
          : null);
      await transactionDb.run(
        `INSERT INTO transactions (
          id, type, amount_paise, category_id, account_id, counterparty_account_id, payment_method,
          local_date, note, merchant, loan_id, linked_transaction_id, created_at, updated_at, local_time,
          transaction_datetime
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          row.id,
          row.type,
          row.amount_paise,
          row.category_id,
          row.account_id,
          row.counterparty_account_id,
          row.payment_method,
          row.local_date,
          row.note,
          row.merchant,
          row.loan_id,
          row.linked_transaction_id,
          row.created_at,
          row.updated_at,
          row.local_time ?? null,
          canonicalDatetime,
        ],
      );
    }
    for (const row of backup.data.loan_repayments) {
      await transactionDb.run(
        `INSERT INTO loan_repayments (id, loan_id, amount_paise, local_date, account_id, note, transaction_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          row.id,
          row.loan_id,
          row.amount_paise,
          row.local_date,
          row.account_id,
          row.note,
          row.transaction_id,
          row.created_at,
        ],
      );
    }
    for (const row of backup.data.monthly_budgets) {
      await transactionDb.run(
        `INSERT INTO monthly_budgets (id, category_id, year_month, amount_paise, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [row.id, row.category_id, row.year_month, row.amount_paise, row.created_at, row.updated_at],
      );
    }
    for (const row of backup.data.recurring_transactions) {
      await transactionDb.run(
        `INSERT INTO recurring_transactions (
          id, type, amount_paise, category_id, account_id, payment_method, frequency,
          next_due_date, notes, is_active, last_notified_date, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          row.id,
          row.type,
          row.amount_paise,
          row.category_id,
          row.account_id,
          row.payment_method,
          row.frequency,
          row.next_due_date,
          row.notes,
          row.is_active,
          row.last_notified_date,
          row.created_at,
          row.updated_at,
        ],
      );
    }
    for (const table of INVESTMENT_TABLES) {
      const columns = INVESTMENT_COLUMNS[table];
      for (const row of backup.data[table] ?? []) {
        await transactionDb.run(
          `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
          columns.map((column) =>
            column === 'is_paused'
              ? ((row[column] ?? 0) as number)
              : ((row[column] ?? null) as string | number | null),
          ),
        );
      }
    }
    const restoredKeys = new Set<string>();
    for (const row of backup.data.app_settings) {
      const key = LEGACY_SETTING_KEYS[row.key] ?? row.key;
      if (restoredKeys.has(key)) continue;
      restoredKeys.add(key);
      await transactionDb.run('INSERT INTO app_settings (key, value) VALUES (?, ?)', [
        key,
        row.value,
      ]);
    }
    if (!backup.data.investment_modules?.length && backup.data.fixed_deposits?.length) {
      await transactionDb.run(
        `INSERT OR IGNORE INTO investment_modules (module, created_at)
         SELECT 'fd', MIN(created_at) FROM fixed_deposits`,
      );
      await transactionDb.run(
        `INSERT INTO investment_activities (id, module, investment_id, ref_id, action, title, amount_paise, activity_date, created_at)
         SELECT lower(hex(randomblob(16))), 'fd', id, NULL, 'created', bank_name, principal_paise, start_date, created_at
         FROM fixed_deposits`,
      );
    }

    const hasVaultBackup =
      backup.data.vault_categories !== undefined ||
      backup.data.vault_items !== undefined ||
      backup.data.vault_item_data !== undefined ||
      backup.data.vault_key_metadata !== undefined ||
      backup.data.vault_settings !== undefined;

    if (hasVaultBackup) {
      await transactionDb.run('DELETE FROM vault_item_data');
      await transactionDb.run('DELETE FROM vault_items');
      await transactionDb.run('DELETE FROM vault_categories');
      await transactionDb.run('DELETE FROM vault_key_metadata');
      await transactionDb.run('DELETE FROM vault_settings');

      for (const row of backup.data.vault_categories ?? []) {
        await transactionDb.run(
          `INSERT INTO vault_categories (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)`,
          [row.id, row.name, row.created_at, row.updated_at],
        );
      }
      for (const row of backup.data.vault_items ?? []) {
        await transactionDb.run(
          `INSERT INTO vault_items (
            id, type, title, category_id, is_archived, is_deleted, deleted_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            row.id,
            row.type,
            row.title,
            row.category_id ?? null,
            row.is_archived ?? 0,
            row.is_deleted ?? 0,
            row.deleted_at ?? null,
            row.created_at,
            row.updated_at,
          ],
        );
      }
      for (const row of backup.data.vault_item_data ?? []) {
        await transactionDb.run(
          `INSERT INTO vault_item_data (
            id, item_id, field_key, ciphertext, iv, auth_tag, key_version, algorithm, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            row.id,
            row.item_id,
            row.field_key,
            row.ciphertext,
            row.iv,
            row.auth_tag,
            row.key_version,
            row.algorithm,
            row.created_at,
            row.updated_at,
          ],
        );
      }
      for (const row of backup.data.vault_key_metadata ?? []) {
        await transactionDb.run(
          `INSERT INTO vault_key_metadata (
            version, wrapped_dek, wrapping_algorithm, wrapping_iv, wrapping_tag, created_at, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            row.version,
            row.wrapped_dek,
            row.wrapping_algorithm,
            row.wrapping_iv,
            row.wrapping_tag,
            row.created_at,
            row.status,
          ],
        );
      }
      for (const row of backup.data.vault_settings ?? []) {
        await transactionDb.run(
          `INSERT INTO vault_settings (key, value, created_at, updated_at) VALUES (?, ?, ?, ?)`,
          [row.key, row.value, row.created_at, row.updated_at],
        );
      }

      const vCatCount = await transactionDb.get<{ count: number }>(
        'SELECT COUNT(*) as count FROM vault_categories',
      );
      if (!vCatCount || vCatCount.count === 0) {
        const timestamp = nowIso();
        for (const name of ['Personal', 'Work', 'Banking', 'Important']) {
          await transactionDb.run(
            'INSERT INTO vault_categories (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)',
            [createId(), name, timestamp, timestamp],
          );
        }
      }
    }
  });
  await clearDeferredSmsQueue();
  await db.withExclusiveTransaction((transactionDb) =>
    transactionDb.run("DELETE FROM pending_sms_transactions WHERE status = 'pending'"),
  );
  refreshWidgetAfterCommit();
  await notifyDataChanged();
  await notifyDataChanged('vault');
}
