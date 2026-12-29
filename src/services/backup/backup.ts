import type { DbClient } from '../../core/database/connection/adapter';
import { CURRENT_SCHEMA_VERSION } from '../../core/database/initialization/migrate';
import type {
  AccountRow,
  BudgetRow,
  CategoryRow,
  FixedDepositRow,
  LoanActivityRow,
  LoanEmiEntryRow,
  LoanEmiScheduleRow,
  LoanRepaymentRow,
  LoanRow,
  RecurringRow,
  TransactionRow,
} from '../../core/database/mappers';
import { notifyDataChanged } from '../../core/database/initialization/notify';
import { clearVaultDerivedNotifications } from '../../core/notifications/notifications';
import {
  normalizeInstitutionCode,
  normalizeInstitutionName,
  repairAccountAndCreditCardDefaults,
  validateLastFourDigits,
} from '../../core/database/repositories/accounts';
import { getAllSettingsMap, getAppSettings } from '../../core/database/repositories/settings';
import { invalidateInvestmentPendingSync } from '../../core/database/repositories/investments';
import { isLocalDateString, nowIso } from '../../shared/utils/dates';
import { sanitizeMerchantForPersistence } from '../../shared/utils/merchantSanitization';
import { ValidationError } from '../../shared/utils/validation';
import { refreshWidgetAfterCommit } from '../../core/database/repositories/transactions';
import {
  classifyVaultError,
  clearDecryptedVaultCache,
  decryptVaultField,
  encryptVaultField,
  generateSafeFreshVaultKeyMetadata,
  getActiveVaultKeyMetadata,
  insertVaultKeyMetadata,
  isVaultExplicitlyLocked,
  isVaultResetInProgress,
  isVaultUnlocked,
  listAllVaultKeyMetadata,
  lockVaultCrypto,
  resetVaultExplicitly,
  resetVaultSessionState,
  seedVaultCategoriesIfEmpty,
  unlockVaultCrypto,
  validateVaultCategoryName,
  validateVaultFieldKey,
  validateVaultItemInput,
  validateVaultReminderFields,
  validateVaultSettingKey,
  type VaultCategoryRow,
  type VaultItemDataRow,
  type VaultItemRow,
  type VaultItemType,
  type VaultKeyMetadata,
  type VaultSettingRow,
} from '../../core/vault';
import { createId } from '../../shared/utils/ids';

export const BACKUP_FORMAT = 'khisafe-backup';
export const BACKUP_VERSION = 1;

export class BackupRequiresVaultUnlockError extends Error {
  constructor(message = 'Vault is locked. Unlock your Vault before continuing.') {
    super(message);
    this.name = 'BackupRequiresVaultUnlockError';
  }
}

type PortableVaultItem = {
  id: string;
  type: VaultItemType;
  title: string;
  category_id: string | null;
  is_archived: number;
  is_deleted: number;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
  fields: Record<string, string>;
};

type BackupTransactionRow = TransactionRow & {
  sms_fingerprint?: string | null;
  sms_reference_hash?: string | null;
  source_fingerprint?: string | null;
  reference_hmac?: string | null;
  dedupe_key?: string | null;
};

type PendingTransactionRow = {
  id: string;
  fingerprint: string;
  reference_id: string | null;
  masked_account: string | null;
  suggested_type: string;
  amount_paise: number;
  local_date: string;
  local_time: string | null;
  transaction_datetime: string | null;
  merchant: string | null;
  payment_method: string | null;
  confidence: number;
  category_id: string | null;
  account_id: string | null;
  counterparty_account_id: string | null;
  linked_transaction_id: string | null;
  status: string;
  transaction_id: string | null;
  created_at: string;
  updated_at: string;
  institution_code: string | null;
  sms_reference_hash: string | null;
  source: string;
  reference_hmac: string | null;
  dedupe_key: string | null;
};

type CustomSmsRuleBackupRow = {
  id: string;
  name: string;
  keyword: string;
  match_type: string;
  category_id: string;
  transaction_type: string | null;
  priority: number;
  is_enabled: number;
  created_at: string;
  updated_at: string;
};

export type BackupPayload = {
  format: typeof BACKUP_FORMAT;
  version: number;
  schemaVersion: number;
  exportedAt: string;
  data: {
    accounts: AccountRow[];
    categories: CategoryRow[];
    loans: LoanRow[];
    transactions: BackupTransactionRow[];
    pending_transactions?: PendingTransactionRow[];
    custom_sms_rules?: CustomSmsRuleBackupRow[];
    loan_repayments: LoanRepaymentRow[];
    loan_activities?: LoanActivityRow[];
    loan_emi_schedules?: LoanEmiScheduleRow[];
    loan_emi_entries?: LoanEmiEntryRow[];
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
    vault_items_portable?: PortableVaultItem[];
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

const EXCLUDED_DEVICE_LOCAL_SETTING_KEYS = new Set<string>([
  'sms_detection_enabled',
  'sms_last_received_at',
  'sms_last_processing_status',
  'sms_last_failure_reason',
]);

const EXCLUDED_DEVICE_LOCAL_SETTING_PREFIXES = ['sms_auto_added_fingerprint:'] as const;
const RUNTIME_NOTIFICATION_SETTING_PREFIXES = [
  'loan_due_notified_',
  'reminder_window_notified_',
  'reminder_notification_notified_',
  'birthday_notified_',
] as const;

const PRESERVED_DEVICE_LOCAL_SETTING_KEYS = new Set<string>([
  'theme_mode',
  'hide_amounts',
  'notifications_enabled',
  'notification_time',
  'default_account_id',
  'default_credit_card_id',
  'sms_auto_add_transactions_enabled',
  'custom_sms_rules_enabled',
]);

const REPLACE_PRESERVED_DEVICE_SETTING_KEYS = new Set<string>([
  'theme_mode',
  'hide_amounts',
  'notifications_enabled',
  'notification_time',
  'sms_detection_enabled',
  'sms_last_received_at',
  'sms_last_processing_status',
  'sms_last_failure_reason',
]);
const REPLACE_PRESERVED_DEVICE_SETTING_PREFIXES = ['sms_auto_added_fingerprint:'] as const;

function isReplacePreservedDeviceSetting(key: string): boolean {
  return (
    REPLACE_PRESERVED_DEVICE_SETTING_KEYS.has(key) ||
    REPLACE_PRESERVED_DEVICE_SETTING_PREFIXES.some((prefix) => key.startsWith(prefix))
  );
}

function isExcludedSmsDeviceSetting(key: string): boolean {
  if (EXCLUDED_DEVICE_LOCAL_SETTING_KEYS.has(key)) return true;
  return EXCLUDED_DEVICE_LOCAL_SETTING_PREFIXES.some((prefix) => key.startsWith(prefix));
}

function isRuntimeNotificationSetting(key: string): boolean {
  return RUNTIME_NOTIFICATION_SETTING_PREFIXES.some((prefix) => key.startsWith(prefix));
}

function isGoogleIntegrationRuntimeSetting(key: string): boolean {
  return key === 'drive_backup_runtime_lock' || key === 'gmail_sync_runtime_lock';
}

function isFinancialBudgetSettingKey(key: string): boolean {
  return /^overall_monthly_budget_\d{4}-\d{2}$/.test(key);
}

function isValidBackfillDeviceSettingValue(
  key: string,
  value: string,
  validActiveNonCardAccountIds: Set<string>,
  validActiveCreditCardIds: Set<string>,
): boolean {
  switch (key) {
    case 'theme_mode':
      return value === 'system' || value === 'light' || value === 'dark';
    case 'hide_amounts':
    case 'notifications_enabled':
    case 'custom_sms_rules_enabled':
    case 'sms_auto_add_transactions_enabled':
      return value === '0' || value === '1';
    case 'notification_time':
      return /^([01]\d|2[0-3]):([0-5]\d)$/.test(value);
    case 'default_account_id':
      return value === '' || validActiveNonCardAccountIds.has(value);
    case 'default_credit_card_id':
      return value === '' || validActiveCreditCardIds.has(value);
    default:
      return false;
  }
}

async function exportPortableVaultItems(db: DbClient): Promise<PortableVaultItem[]> {
  const vaultItems = await db.all<VaultItemRow>(
    'SELECT * FROM vault_items ORDER BY created_at ASC, id ASC',
  );
  const vaultDataRows = await db.all<VaultItemDataRow>(
    'SELECT * FROM vault_item_data ORDER BY item_id ASC, field_key ASC',
  );

  if (vaultItems.length === 0 && vaultDataRows.length === 0) {
    return [];
  }

  if (isVaultExplicitlyLocked()) {
    throw new BackupRequiresVaultUnlockError(
      'Vault is locked. Unlock your Vault before creating a full backup.',
    );
  }

  const itemIds = new Set(vaultItems.map((item) => item.id));
  for (const row of vaultDataRows) {
    if (!itemIds.has(row.item_id)) {
      throw new Error(
        `Vault data integrity error: encrypted field "${row.field_key}" references missing item "${row.item_id}".`,
      );
    }
  }

  const activeKey = await getActiveVaultKeyMetadata(db);
  let unlocked = await isVaultUnlocked();
  if (!unlocked) {
    if (!activeKey) {
      throw new Error(
        'Vault encryption key metadata is missing. Cannot decrypt Vault data for backup.',
      );
    }
    try {
      unlocked = await unlockVaultCrypto(activeKey);
    } catch (cause) {
      const vaultError = classifyVaultError(cause);
      if (vaultError.kind === 'auth_required' || vaultError.kind === 'locked') {
        throw new BackupRequiresVaultUnlockError(
          `Vault could not be unlocked for backup: ${
            cause instanceof Error ? cause.message : 'unlock failed'
          }`,
        );
      }
      throw new Error(
        `Vault could not be unlocked for backup: ${
          cause instanceof Error ? cause.message : 'unlock failed'
        }`,
      );
    }
    if (!unlocked) {
      throw new BackupRequiresVaultUnlockError(
        'Vault could not be unlocked. Unlock your Vault before creating a backup.',
      );
    }
    resetVaultSessionState('unlocked');
  }

  const fieldsByItem = new Map<string, Record<string, string>>();
  for (const row of vaultDataRows) {
    let plaintext: string;
    try {
      plaintext = await decryptVaultField(row.item_id, row.field_key, {
        ciphertext: row.ciphertext,
        iv: row.iv,
        authTag: row.auth_tag,
        keyVersion: row.key_version,
        algorithm: row.algorithm,
      });
    } catch (cause) {
      throw new Error(
        `Failed to decrypt Vault field "${row.field_key}" for item "${row.item_id}": ${
          cause instanceof Error ? cause.message : 'decryption failed'
        }`,
      );
    }
    const itemFields = fieldsByItem.get(row.item_id) ?? {};
    itemFields[row.field_key] = plaintext;
    fieldsByItem.set(row.item_id, itemFields);
  }

  return vaultItems.map((item) => ({
    id: item.id,
    type: item.type as VaultItemType,
    title: item.title,
    category_id: item.category_id ?? null,
    is_archived: item.is_archived ?? 0,
    is_deleted: item.is_deleted ?? 0,
    deleted_at: item.deleted_at ?? null,
    created_at: item.created_at,
    updated_at: item.updated_at,
    fields: fieldsByItem.get(item.id) ?? {},
  }));
}

export async function createBackup(db: DbClient): Promise<BackupPayload> {
  const settings = await getAllSettingsMap(db);
  for (const key of Object.keys(settings)) {
    if (
      isExcludedSmsDeviceSetting(key) ||
      isRuntimeNotificationSetting(key) ||
      isGoogleIntegrationRuntimeSetting(key)
    ) {
      delete settings[key];
    }
  }
  const vaultCategories = await db.all<VaultCategoryRow>('SELECT * FROM vault_categories');
  const vaultSettings = await db.all<VaultSettingRow>('SELECT * FROM vault_settings');
  const portableVaultItems = await exportPortableVaultItems(db);

  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    schemaVersion: CURRENT_SCHEMA_VERSION,
    exportedAt: nowIso(),
    data: {
      accounts: await db.all<AccountRow>('SELECT * FROM accounts'),
      categories: await db.all<CategoryRow>('SELECT * FROM categories'),
      loans: await db.all<LoanRow>('SELECT * FROM loans'),
      transactions: await db.all<BackupTransactionRow>('SELECT * FROM transactions'),
      pending_transactions: await db.all<PendingTransactionRow>(
        'SELECT * FROM pending_transactions',
      ),
      custom_sms_rules: await db.all<CustomSmsRuleBackupRow>('SELECT * FROM custom_sms_rules'),
      loan_repayments: await db.all<LoanRepaymentRow>('SELECT * FROM loan_repayments'),
      loan_activities: await db.all<LoanActivityRow>('SELECT * FROM loan_activities'),
      loan_emi_schedules: await db.all<LoanEmiScheduleRow>('SELECT * FROM loan_emi_schedules'),
      loan_emi_entries: await db.all<LoanEmiEntryRow>('SELECT * FROM loan_emi_entries'),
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
      vault_categories: vaultCategories,
      vault_items_portable: portableVaultItems,
      vault_settings: vaultSettings,
      app_settings: Object.entries(settings).map(([key, value]) => ({ key, value })),
    },
  };
}

function validateVaultCategoriesPayload(categories: unknown): Set<string> {
  if (!Array.isArray(categories)) {
    throw new ValidationError('Backup contains invalid vault categories');
  }
  const categoryIds = new Set<string>();
  const categoryNames = new Set<string>();
  for (const entry of categories) {
    if (!entry || typeof entry !== 'object') {
      throw new ValidationError('Backup contains an invalid vault category');
    }
    const category = entry as Partial<VaultCategoryRow>;
    if (typeof category.id !== 'string' || !category.id.trim()) {
      throw new ValidationError('Backup vault category is missing an ID');
    }
    if (categoryIds.has(category.id)) {
      throw new ValidationError('Backup contains duplicate vault category IDs');
    }
    const validName = validateVaultCategoryName(category.name ?? '');
    const normalizedName = validName.toLowerCase();
    if (categoryNames.has(normalizedName)) {
      throw new ValidationError('Backup contains duplicate vault category names');
    }
    if (typeof category.created_at !== 'string' || !category.created_at.trim()) {
      throw new ValidationError('Backup vault category is missing created_at');
    }
    if (typeof category.updated_at !== 'string' || !category.updated_at.trim()) {
      throw new ValidationError('Backup vault category is missing updated_at');
    }
    categoryIds.add(category.id);
    categoryNames.add(normalizedName);
  }
  return categoryIds;
}

function validateVaultSettingsPayload(settings: unknown): void {
  if (!Array.isArray(settings)) {
    throw new ValidationError('Backup contains invalid vault settings');
  }
  for (const entry of settings) {
    if (!entry || typeof entry !== 'object') {
      throw new ValidationError('Backup contains an invalid vault setting');
    }
    const setting = entry as Partial<VaultSettingRow>;
    validateVaultSettingKey(setting.key ?? '');
    if (typeof setting.value !== 'string') {
      throw new ValidationError('Backup vault setting value must be a string');
    }
    if (typeof setting.created_at !== 'string' || !setting.created_at.trim()) {
      throw new ValidationError('Backup vault setting is missing created_at');
    }
    if (typeof setting.updated_at !== 'string' || !setting.updated_at.trim()) {
      throw new ValidationError('Backup vault setting is missing updated_at');
    }
  }
}

function validatePortableVaultItemsPayload(items: unknown, categoryIds: Set<string> | null): void {
  if (!Array.isArray(items)) {
    throw new ValidationError('Backup is missing portable Vault items');
  }
  const seenItemIds = new Set<string>();
  for (const entry of items) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new ValidationError('Backup contains an invalid portable Vault item');
    }
    const item = entry as Partial<PortableVaultItem>;
    if (typeof item.id !== 'string' || !item.id.trim()) {
      throw new ValidationError('Backup portable Vault item is missing an ID');
    }
    if (seenItemIds.has(item.id)) {
      throw new ValidationError('Backup contains duplicate Vault item IDs');
    }
    seenItemIds.add(item.id);
    validateVaultItemInput({ type: item.type, title: item.title });
    if (item.category_id !== null && item.category_id !== undefined) {
      if (typeof item.category_id !== 'string' || !item.category_id.trim()) {
        throw new ValidationError('Backup portable Vault item has an invalid category_id');
      }
      if (categoryIds && !categoryIds.has(item.category_id)) {
        throw new ValidationError(
          `Backup portable Vault item references missing category "${item.category_id}"`,
        );
      }
    }
    if (item.is_archived !== 0 && item.is_archived !== 1) {
      throw new ValidationError('Backup portable Vault item has an invalid is_archived flag');
    }
    if (item.is_deleted !== 0 && item.is_deleted !== 1) {
      throw new ValidationError('Backup portable Vault item has an invalid is_deleted flag');
    }
    if (
      item.deleted_at !== null &&
      item.deleted_at !== undefined &&
      typeof item.deleted_at !== 'string'
    ) {
      throw new ValidationError('Backup portable Vault item has an invalid deleted_at');
    }
    if (typeof item.created_at !== 'string' || !item.created_at.trim()) {
      throw new ValidationError('Backup portable Vault item is missing created_at');
    }
    if (typeof item.updated_at !== 'string' || !item.updated_at.trim()) {
      throw new ValidationError('Backup portable Vault item is missing updated_at');
    }
    if (!item.fields || typeof item.fields !== 'object' || Array.isArray(item.fields)) {
      throw new ValidationError('Backup portable Vault item is missing fields');
    }
    const seenFieldKeys = new Set<string>();
    for (const [fieldKey, fieldValue] of Object.entries(item.fields)) {
      const validKey = validateVaultFieldKey(fieldKey);
      if (seenFieldKeys.has(validKey)) {
        throw new ValidationError(`Backup Vault item contains duplicate field key "${validKey}"`);
      }
      seenFieldKeys.add(validKey);
      if (typeof fieldValue !== 'string') {
        throw new ValidationError(`Backup Vault field "${fieldKey}" must have a string value`);
      }
    }
    if (item.type === 'REMINDER') {
      validateVaultReminderFields(item.fields);
    }
  }
}

const VALID_ACCOUNT_TYPES = new Set(['cash', 'bank', 'credit_card']);
const VALID_CATEGORY_KINDS = new Set(['income', 'expense']);
const VALID_LOAN_DIRECTIONS = new Set(['lent', 'borrowed']);
const VALID_TRANSACTION_TYPES = new Set([
  'income',
  'expense',
  'transfer',
  'loan_given',
  'loan_received',
  'loan_repayment',
  'credit_card_payment',
  'refund',
]);
const VALID_PENDING_TRANSACTION_TYPES = new Set([
  'income',
  'expense',
  'refund',
  'transfer',
  'credit_card_payment',
]);
const VALID_PAYMENT_METHODS = new Set([
  'cash',
  'upi',
  'debit_card',
  'credit_card',
  'bank_transfer',
  'other',
]);
const VALID_RECURRING_FREQUENCIES = new Set(['daily', 'weekly', 'monthly', 'yearly']);
const VALID_FD_PAYOUT_TYPES = new Set(['cumulative', 'monthly', 'quarterly', 'half_yearly']);
const VALID_COMPOUNDING_FREQUENCIES = new Set(['monthly', 'quarterly', 'half_yearly', 'yearly']);
const VALID_RD_FREQUENCIES = new Set([
  'daily',
  'weekly',
  'monthly',
  'quarterly',
  'half_yearly',
  'yearly',
]);
const VALID_INVESTMENT_MODULES = new Set(['fd', 'rd', 'mf']);
const VALID_MF_CATEGORIES = new Set([
  'large_cap',
  'mid_cap',
  'small_cap',
  'flexi_cap',
  'multi_cap',
  'index_fund',
  'elss',
  'debt',
  'hybrid',
  'other',
]);
const VALID_MF_TYPES = new Set(['lumpsum', 'sip']);
const VALID_MF_STATUSES = new Set(['active', 'paused', 'completed', 'closed']);
const VALID_MF_TX_TYPES = new Set(['lumpsum', 'sip', 'manual']);
const VALID_MF_PENDING_STATUSES = new Set(['pending', 'accepted', 'deleted', 'skipped']);
const VALID_INVESTMENT_ACTIONS = new Set([
  'created',
  'instalment',
  'closed',
  'valuation',
  'investment',
]);

function collectUniqueRecordIds(rows: unknown[], entityLabel: string): Set<string> {
  const ids = new Set<string>();
  for (const entry of rows) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new ValidationError(`Backup contains an invalid ${entityLabel} record`);
    }
    const id = (entry as { id?: unknown }).id;
    if (typeof id !== 'string' || !id.trim()) {
      throw new ValidationError(`Backup ${entityLabel} record is missing an ID`);
    }
    if (ids.has(id)) {
      throw new ValidationError(`Backup contains duplicate ${entityLabel} ID "${id}"`);
    }
    ids.add(id);
  }
  return ids;
}

function isValidLocalDate(value: unknown): value is string {
  return typeof value === 'string' && isLocalDateString(value);
}

function isValidOptionalLocalDate(value: unknown): boolean {
  return value === null || value === undefined || isValidLocalDate(value);
}

function validateBackupPayload(backup: BackupPayload): BackupPayload {
  if (!backup || typeof backup !== 'object') {
    throw new ValidationError('Backup file is empty or invalid');
  }
  if (backup.format !== BACKUP_FORMAT) {
    throw new ValidationError('This file is not a Khisafe backup');
  }
  if (backup.version !== BACKUP_VERSION) {
    throw new ValidationError(
      `Unsupported backup version: ${String(backup.version)}. Expected version ${BACKUP_VERSION}.`,
    );
  }
  if (!Number.isInteger(backup.schemaVersion) || backup.schemaVersion !== CURRENT_SCHEMA_VERSION) {
    throw new ValidationError(
      `Unsupported backup schema version: ${String(backup.schemaVersion)}. Expected schema version ${CURRENT_SCHEMA_VERSION}.`,
    );
  }
  if (typeof backup.exportedAt !== 'string' || !backup.exportedAt.trim()) {
    throw new ValidationError('Backup is missing its export date');
  }
  if (!backup.data) {
    throw new ValidationError('Backup is missing data');
  }
  if (typeof backup.data !== 'object' || Array.isArray(backup.data)) {
    throw new ValidationError('Backup data has an invalid structure');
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
  const requiredCurrent = [
    'pending_transactions',
    'custom_sms_rules',
    'loan_activities',
    'loan_emi_schedules',
    'loan_emi_entries',
    'fixed_deposits',
    'investment_modules',
    'recurring_deposits',
    'recurring_deposit_transactions',
    'recurring_deposit_pending',
    'investment_activities',
    'mutual_funds',
    'mf_transactions',
    'mf_recurring_schedules',
    'mf_pending_entries',
    'mf_valuations',
    'vault_categories',
    'vault_items_portable',
    'vault_settings',
  ] as const;
  for (const key of requiredCurrent) {
    if (!Array.isArray(backup.data[key])) {
      throw new ValidationError(`Backup is missing ${key}`);
    }
  }

  const rawBackupData = backup.data as Record<string, unknown>;
  if (
    rawBackupData.vault_key_metadata !== undefined ||
    rawBackupData.vault_item_data !== undefined ||
    rawBackupData.vault_items !== undefined
  ) {
    throw new ValidationError(
      'Portable backup must not contain device-bound Vault key metadata or raw ciphertext records',
    );
  }
  const vaultCategoryIds = validateVaultCategoriesPayload(backup.data.vault_categories);
  validateVaultSettingsPayload(backup.data.vault_settings);
  validatePortableVaultItemsPayload(backup.data.vault_items_portable, vaultCategoryIds);

  const accountIds = collectUniqueRecordIds(backup.data.accounts, 'account');
  for (const account of backup.data.accounts) {
    if (!account.name?.trim() || !VALID_ACCOUNT_TYPES.has(account.type)) {
      throw new ValidationError('Backup contains an invalid account');
    }
    if (!Number.isInteger(account.opening_balance_paise)) {
      throw new ValidationError('Backup account balances must be integer paise');
    }
    if (
      account.credit_limit_paise !== null &&
      account.credit_limit_paise !== undefined &&
      !Number.isInteger(account.credit_limit_paise)
    ) {
      throw new ValidationError('Backup account credit limit must be an integer');
    }
    if (
      account.is_archived !== undefined &&
      account.is_archived !== 0 &&
      account.is_archived !== 1
    ) {
      throw new ValidationError('Backup account has an invalid archive flag');
    }
    if (
      account.institution_code !== undefined &&
      account.institution_code !== null &&
      typeof account.institution_code !== 'string'
    ) {
      throw new ValidationError('Backup account has an invalid institution_code');
    }
    if (
      account.institution_name !== undefined &&
      account.institution_name !== null &&
      typeof account.institution_name !== 'string'
    ) {
      throw new ValidationError('Backup account has an invalid institution_name');
    }
    if (account.last_four_digits !== undefined && account.last_four_digits !== null) {
      if (typeof account.last_four_digits !== 'string') {
        throw new ValidationError('Backup account has an invalid last_four_digits');
      }
      validateLastFourDigits(account.last_four_digits);
    }
    if (account.billing_cycle_closing_day !== null) {
      if (
        !Number.isInteger(account.billing_cycle_closing_day) ||
        account.billing_cycle_closing_day < 1 ||
        account.billing_cycle_closing_day > 31
      ) {
        throw new ValidationError(
          'Backup account billing_cycle_closing_day must be null or an integer between 1 and 31',
        );
      }
    }
    if (account.payment_due_day !== null) {
      if (
        !Number.isInteger(account.payment_due_day) ||
        account.payment_due_day < 1 ||
        account.payment_due_day > 31
      ) {
        throw new ValidationError(
          'Backup account payment_due_day must be null or an integer between 1 and 31',
        );
      }
    }
    if (account.advance_reminder_enabled !== 0 && account.advance_reminder_enabled !== 1) {
      throw new ValidationError('Backup account advance_reminder_enabled must be 0 or 1');
    }
    if (
      !Number.isInteger(account.reminder_days_before) ||
      account.reminder_days_before < 1 ||
      account.reminder_days_before > 7
    ) {
      throw new ValidationError(
        'Backup account reminder_days_before must be an integer between 1 and 7',
      );
    }
    if (account.due_date_reminder_enabled !== 0 && account.due_date_reminder_enabled !== 1) {
      throw new ValidationError('Backup account due_date_reminder_enabled must be 0 or 1');
    }
  }

  const categoryIds = collectUniqueRecordIds(backup.data.categories, 'category');
  for (const category of backup.data.categories) {
    if (
      !category.name?.trim() ||
      !VALID_CATEGORY_KINDS.has(category.kind) ||
      !category.icon?.trim() ||
      !category.color?.trim()
    ) {
      throw new ValidationError('Backup contains an invalid category');
    }
    if (
      category.is_archived !== undefined &&
      category.is_archived !== 0 &&
      category.is_archived !== 1
    ) {
      throw new ValidationError('Backup category has an invalid archive flag');
    }
    if (category.sort_order !== undefined && !Number.isInteger(category.sort_order)) {
      throw new ValidationError('Backup category sort_order must be an integer');
    }
  }

  const loanIds = collectUniqueRecordIds(backup.data.loans, 'loan');
  for (const loan of backup.data.loans) {
    if (
      !VALID_LOAN_DIRECTIONS.has(loan.direction) ||
      !loan.person_name?.trim() ||
      !Number.isInteger(loan.principal_paise) ||
      loan.principal_paise <= 0 ||
      !loan.local_date?.trim()
    ) {
      throw new ValidationError('Backup contains an invalid loan');
    }
    if (!accountIds.has(loan.account_id)) {
      throw new ValidationError(`Backup loan references missing account "${loan.account_id}"`);
    }
  }

  const transactionIds = collectUniqueRecordIds(backup.data.transactions, 'transaction');
  const seenSmsFingerprints = new Set<string>();
  const seenSourceFingerprints = new Set<string>();
  const seenTransactionDedupeKeys = new Set<string>();
  for (const tx of backup.data.transactions) {
    if (
      !VALID_TRANSACTION_TYPES.has(tx.type) ||
      !Number.isInteger(tx.amount_paise) ||
      tx.amount_paise <= 0 ||
      !tx.local_date?.trim()
    ) {
      throw new ValidationError('Backup contains an invalid transaction');
    }
    if (
      tx.payment_method !== null &&
      tx.payment_method !== undefined &&
      !VALID_PAYMENT_METHODS.has(tx.payment_method)
    ) {
      throw new ValidationError('Backup transaction has an invalid payment method');
    }
    if (tx.category_id && !categoryIds.has(tx.category_id)) {
      throw new ValidationError(
        `Backup transaction references missing category "${tx.category_id}"`,
      );
    }
    if (tx.account_id && !accountIds.has(tx.account_id)) {
      throw new ValidationError(`Backup transaction references missing account "${tx.account_id}"`);
    }
    if (tx.counterparty_account_id && !accountIds.has(tx.counterparty_account_id)) {
      throw new ValidationError(
        `Backup transaction references missing counterparty account "${tx.counterparty_account_id}"`,
      );
    }
    if (tx.loan_id && !loanIds.has(tx.loan_id)) {
      throw new ValidationError(`Backup transaction references missing loan "${tx.loan_id}"`);
    }
    if (tx.linked_transaction_id && !transactionIds.has(tx.linked_transaction_id)) {
      throw new ValidationError(
        `Backup transaction references missing linked transaction "${tx.linked_transaction_id}"`,
      );
    }
    for (const value of [
      tx.sms_fingerprint,
      tx.sms_reference_hash,
      tx.source_fingerprint,
      tx.reference_hmac,
      tx.dedupe_key,
    ]) {
      if (value !== null && value !== undefined && typeof value !== 'string') {
        throw new ValidationError('Backup transaction contains invalid SMS identity data');
      }
    }
    if (
      [
        tx.sms_fingerprint,
        tx.sms_reference_hash,
        tx.source_fingerprint,
        tx.reference_hmac,
        tx.dedupe_key,
      ].some((value) => value === undefined)
    ) {
      throw new ValidationError('Backup transaction is missing SMS identity metadata fields');
    }
    if (tx.sms_fingerprint) {
      if (seenSmsFingerprints.has(tx.sms_fingerprint)) {
        throw new ValidationError('Backup contains duplicate legacy SMS fingerprints');
      }
      seenSmsFingerprints.add(tx.sms_fingerprint);
    }
    const sourceFingerprint = tx.source_fingerprint ?? tx.sms_fingerprint;
    if (sourceFingerprint) {
      if (seenSourceFingerprints.has(sourceFingerprint)) {
        throw new ValidationError('Backup contains duplicate transaction source fingerprints');
      }
      seenSourceFingerprints.add(sourceFingerprint);
    }
    const dedupeKey = tx.dedupe_key ?? (tx.sms_fingerprint ? `legacy:${tx.sms_fingerprint}` : null);
    if (dedupeKey) {
      if (seenTransactionDedupeKeys.has(dedupeKey)) {
        throw new ValidationError('Backup contains duplicate transaction deduplication keys');
      }
      seenTransactionDedupeKeys.add(dedupeKey);
    }
  }

  collectUniqueRecordIds(backup.data.pending_transactions ?? [], 'pending transaction');
  const seenPendingFingerprints = new Set<string>();
  const seenPendingDedupeKeys = new Set<string>();
  for (const pending of backup.data.pending_transactions ?? []) {
    if (
      typeof pending.fingerprint !== 'string' ||
      !pending.fingerprint.trim() ||
      !VALID_PENDING_TRANSACTION_TYPES.has(pending.suggested_type) ||
      !Number.isSafeInteger(pending.amount_paise) ||
      pending.amount_paise <= 0 ||
      typeof pending.local_date !== 'string' ||
      !pending.local_date.trim() ||
      !Number.isInteger(pending.confidence) ||
      pending.confidence < 0 ||
      pending.confidence > 100 ||
      !['pending', 'dismissed', 'confirmed'].includes(pending.status) ||
      !['sms', 'email'].includes(pending.source)
    ) {
      throw new ValidationError('Backup contains an invalid pending transaction');
    }
    if (pending.payment_method && !VALID_PAYMENT_METHODS.has(pending.payment_method)) {
      throw new ValidationError('Pending transaction has an invalid payment method');
    }
    for (const value of [
      pending.reference_id,
      pending.masked_account,
      pending.local_time,
      pending.transaction_datetime,
      pending.merchant,
      pending.institution_code,
      pending.sms_reference_hash,
      pending.reference_hmac,
      pending.dedupe_key,
    ]) {
      if (value !== null && value !== undefined && typeof value !== 'string') {
        throw new ValidationError('Pending transaction contains invalid optional fields');
      }
    }
    if (pending.category_id && !categoryIds.has(pending.category_id)) {
      throw new ValidationError('Pending transaction references a missing category');
    }
    if (pending.account_id && !accountIds.has(pending.account_id)) {
      throw new ValidationError('Pending transaction references a missing account');
    }
    if (pending.counterparty_account_id && !accountIds.has(pending.counterparty_account_id)) {
      throw new ValidationError('Pending transaction references a missing counterparty account');
    }
    if (pending.linked_transaction_id && !transactionIds.has(pending.linked_transaction_id)) {
      throw new ValidationError('Pending transaction references a missing linked transaction');
    }
    if (pending.transaction_id && !transactionIds.has(pending.transaction_id)) {
      throw new ValidationError('Pending transaction references a missing transaction');
    }
    if (seenPendingFingerprints.has(pending.fingerprint)) {
      throw new ValidationError('Backup contains duplicate pending transaction fingerprints');
    }
    seenPendingFingerprints.add(pending.fingerprint);
    if (pending.dedupe_key) {
      if (seenPendingDedupeKeys.has(pending.dedupe_key)) {
        throw new ValidationError(
          'Backup contains duplicate pending transaction deduplication keys',
        );
      }
      seenPendingDedupeKeys.add(pending.dedupe_key);
    }
  }

  collectUniqueRecordIds(backup.data.custom_sms_rules ?? [], 'custom SMS rule');
  for (const rule of backup.data.custom_sms_rules ?? []) {
    if (
      typeof rule.name !== 'string' ||
      !rule.name.trim() ||
      typeof rule.keyword !== 'string' ||
      !rule.keyword.trim() ||
      !['contains', 'exact', 'starts_with', 'ends_with'].includes(rule.match_type) ||
      typeof rule.category_id !== 'string' ||
      !categoryIds.has(rule.category_id) ||
      (rule.transaction_type !== null &&
        !['any', 'expense', 'income'].includes(rule.transaction_type)) ||
      !Number.isInteger(rule.priority) ||
      (rule.is_enabled !== 0 && rule.is_enabled !== 1) ||
      typeof rule.created_at !== 'string' ||
      !rule.created_at.trim() ||
      typeof rule.updated_at !== 'string' ||
      !rule.updated_at.trim()
    ) {
      throw new ValidationError('Backup contains an invalid custom SMS rule');
    }
  }

  collectUniqueRecordIds(backup.data.loan_repayments, 'loan_repayment');
  for (const repayment of backup.data.loan_repayments) {
    if (
      !Number.isInteger(repayment.amount_paise) ||
      repayment.amount_paise <= 0 ||
      !repayment.local_date?.trim()
    ) {
      throw new ValidationError('Backup contains an invalid loan repayment');
    }
    if (!loanIds.has(repayment.loan_id)) {
      throw new ValidationError(
        `Backup loan repayment references missing loan "${repayment.loan_id}"`,
      );
    }
    if (repayment.account_id && !accountIds.has(repayment.account_id)) {
      throw new ValidationError(
        `Backup loan repayment references missing account "${repayment.account_id}"`,
      );
    }
    if (repayment.transaction_id && !transactionIds.has(repayment.transaction_id)) {
      throw new ValidationError(
        `Backup loan repayment references missing transaction "${repayment.transaction_id}"`,
      );
    }
  }

  const scheduleIds = collectUniqueRecordIds(
    backup.data.loan_emi_schedules ?? [],
    'loan EMI schedule',
  );
  for (const schedule of backup.data.loan_emi_schedules ?? []) {
    if (
      !loanIds.has(schedule.loan_id) ||
      schedule.frequency !== 'monthly' ||
      !Number.isInteger(schedule.amount_paise) ||
      schedule.amount_paise <= 0 ||
      !schedule.start_date?.trim() ||
      !schedule.next_due_date?.trim() ||
      !Number.isInteger(schedule.advance_days) ||
      schedule.advance_days < 1 ||
      schedule.advance_days > 28
    ) {
      throw new ValidationError('Backup contains an invalid loan EMI schedule');
    }
  }
  collectUniqueRecordIds(backup.data.loan_activities ?? [], 'loan activity');
  for (const activity of backup.data.loan_activities ?? []) {
    if (
      activity.kind !== 'additional_amount' ||
      !loanIds.has(activity.loan_id) ||
      !Number.isInteger(activity.amount_paise) ||
      activity.amount_paise <= 0
    ) {
      throw new ValidationError('Backup contains an invalid loan activity');
    }
  }
  const emiEntryIds = collectUniqueRecordIds(backup.data.loan_emi_entries ?? [], 'loan EMI entry');
  for (const entry of backup.data.loan_emi_entries ?? []) {
    if (
      !loanIds.has(entry.loan_id) ||
      !scheduleIds.has(entry.schedule_id) ||
      !entry.stable_key?.trim() ||
      !Number.isInteger(entry.amount_paise) ||
      entry.amount_paise <= 0 ||
      !Number.isInteger(entry.instalment_count) ||
      entry.instalment_count <= 0
    ) {
      throw new ValidationError('Backup contains an invalid loan EMI entry');
    }
  }
  for (const repayment of backup.data.loan_repayments) {
    if (repayment.emi_entry_id && !emiEntryIds.has(repayment.emi_entry_id)) {
      throw new ValidationError(
        `Backup loan repayment references missing EMI entry "${repayment.emi_entry_id}"`,
      );
    }
  }

  collectUniqueRecordIds(backup.data.monthly_budgets, 'monthly_budget');
  const seenBudgetKeys = new Set<string>();
  for (const budget of backup.data.monthly_budgets) {
    if (typeof budget.category_id !== 'string' || !categoryIds.has(budget.category_id)) {
      throw new ValidationError(
        `Backup monthly budget references missing category "${String(budget.category_id)}"`,
      );
    }
    if (typeof budget.year_month !== 'string' || !/^\d{4}-\d{2}$/.test(budget.year_month)) {
      throw new ValidationError('Backup contains an invalid monthly budget period');
    }
    if (!Number.isInteger(budget.amount_paise) || budget.amount_paise <= 0) {
      throw new ValidationError('Backup monthly budget amount must be positive integer paise');
    }
    const combo = `${budget.category_id}|${budget.year_month}`;
    if (seenBudgetKeys.has(combo)) {
      throw new ValidationError(
        `Backup contains duplicate monthly budget for category "${budget.category_id}" and month "${budget.year_month}"`,
      );
    }
    seenBudgetKeys.add(combo);
  }

  collectUniqueRecordIds(backup.data.recurring_transactions, 'recurring_transaction');
  for (const recurring of backup.data.recurring_transactions) {
    if (
      !VALID_CATEGORY_KINDS.has(recurring.type) ||
      !Number.isInteger(recurring.amount_paise) ||
      recurring.amount_paise <= 0 ||
      !VALID_RECURRING_FREQUENCIES.has(recurring.frequency) ||
      !recurring.next_due_date?.trim()
    ) {
      throw new ValidationError('Backup contains an invalid recurring transaction');
    }
    if (!categoryIds.has(recurring.category_id)) {
      throw new ValidationError(
        `Backup recurring transaction references missing category "${recurring.category_id}"`,
      );
    }
    if (!accountIds.has(recurring.account_id)) {
      throw new ValidationError(
        `Backup recurring transaction references missing account "${recurring.account_id}"`,
      );
    }
  }

  const fdIds = collectUniqueRecordIds(backup.data.fixed_deposits ?? [], 'fixed_deposit');
  for (const fd of backup.data.fixed_deposits ?? []) {
    if (
      !fd.bank_name?.trim() ||
      !Number.isInteger(fd.principal_paise) ||
      fd.principal_paise <= 0 ||
      typeof fd.interest_rate !== 'number' ||
      fd.interest_rate < 0 ||
      !VALID_FD_PAYOUT_TYPES.has(fd.payout_type) ||
      !VALID_COMPOUNDING_FREQUENCIES.has(fd.compounding_frequency)
    ) {
      throw new ValidationError('Backup contains an invalid fixed deposit');
    }
    if (fd.reinvested_to_id && !fdIds.has(fd.reinvested_to_id)) {
      throw new ValidationError(
        `Backup fixed deposit references missing reinvested_to_id "${fd.reinvested_to_id}"`,
      );
    }
    if (fd.reinvested_from_id && !fdIds.has(fd.reinvested_from_id)) {
      throw new ValidationError(
        `Backup fixed deposit references missing reinvested_from_id "${fd.reinvested_from_id}"`,
      );
    }
  }

  const seenModules = new Set<string>();
  for (const mod of backup.data.investment_modules ?? []) {
    const moduleName = (mod as { module?: unknown })?.module;
    if (typeof moduleName !== 'string' || !VALID_INVESTMENT_MODULES.has(moduleName)) {
      throw new ValidationError('Backup contains an invalid investment module');
    }
    if (seenModules.has(moduleName)) {
      throw new ValidationError(`Backup contains duplicate investment module "${moduleName}"`);
    }
    seenModules.add(moduleName);
  }

  const rdIds = collectUniqueRecordIds(backup.data.recurring_deposits ?? [], 'recurring_deposit');
  for (const rd of backup.data.recurring_deposits ?? []) {
    if (
      typeof rd.bank_name !== 'string' ||
      !rd.bank_name.trim() ||
      !Number.isInteger(rd.instalment_paise) ||
      (rd.instalment_paise as number) <= 0 ||
      !VALID_RD_FREQUENCIES.has(String(rd.instalment_frequency)) ||
      typeof rd.interest_rate !== 'number' ||
      rd.interest_rate < 0 ||
      !VALID_COMPOUNDING_FREQUENCIES.has(String(rd.compounding_frequency)) ||
      !isValidLocalDate(rd.start_date) ||
      !isValidLocalDate(rd.maturity_date) ||
      rd.maturity_date <= rd.start_date
    ) {
      throw new ValidationError('Backup contains an invalid recurring deposit');
    }
  }

  collectUniqueRecordIds(
    backup.data.recurring_deposit_transactions ?? [],
    'recurring_deposit_transaction',
  );
  for (const rdt of backup.data.recurring_deposit_transactions ?? []) {
    if (
      typeof rdt.rd_id !== 'string' ||
      !rdIds.has(rdt.rd_id) ||
      !Number.isInteger(rdt.amount_paise) ||
      (rdt.amount_paise as number) <= 0 ||
      !isValidLocalDate(rdt.local_date) ||
      !isValidOptionalLocalDate(rdt.scheduled_date)
    ) {
      throw new ValidationError('Backup contains an invalid recurring deposit transaction');
    }
  }

  collectUniqueRecordIds(backup.data.recurring_deposit_pending ?? [], 'recurring_deposit_pending');
  for (const rdp of backup.data.recurring_deposit_pending ?? []) {
    if (
      typeof rdp.rd_id !== 'string' ||
      !rdIds.has(rdp.rd_id) ||
      !Number.isInteger(rdp.amount_paise) ||
      (rdp.amount_paise as number) <= 0 ||
      !isValidLocalDate(rdp.scheduled_date)
    ) {
      throw new ValidationError('Backup contains an invalid recurring deposit pending entry');
    }
  }

  const mfIds = collectUniqueRecordIds(backup.data.mutual_funds ?? [], 'mutual_fund');
  for (const mf of backup.data.mutual_funds ?? []) {
    const status = (mf.status as string | undefined) ?? 'active';
    const initialPaise = (mf.initial_amount_paise as number | undefined) ?? 0;
    if (
      typeof mf.name !== 'string' ||
      !mf.name.trim() ||
      !VALID_MF_CATEGORIES.has(String(mf.category)) ||
      !VALID_MF_TYPES.has(String(mf.investment_type)) ||
      !VALID_MF_STATUSES.has(status) ||
      !Number.isInteger(initialPaise) ||
      initialPaise < 0 ||
      !Number.isInteger(mf.current_value_paise) ||
      (mf.current_value_paise as number) < 0
    ) {
      throw new ValidationError('Backup contains an invalid mutual fund');
    }
  }

  collectUniqueRecordIds(backup.data.mf_transactions ?? [], 'mf_transaction');
  for (const mft of backup.data.mf_transactions ?? []) {
    if (
      typeof mft.mf_id !== 'string' ||
      !mfIds.has(mft.mf_id) ||
      !Number.isInteger(mft.amount_paise) ||
      (mft.amount_paise as number) <= 0 ||
      !VALID_MF_TX_TYPES.has(String(mft.transaction_type)) ||
      !isValidLocalDate(mft.transaction_date)
    ) {
      throw new ValidationError('Backup contains an invalid mutual fund transaction');
    }
  }

  const mfScheduleIds = collectUniqueRecordIds(
    backup.data.mf_recurring_schedules ?? [],
    'mf_recurring_schedule',
  );
  for (const mfs of backup.data.mf_recurring_schedules ?? []) {
    const frequency = (mfs.frequency as string | undefined) ?? 'monthly';
    const status = (mfs.status as string | undefined) ?? 'active';
    if (
      typeof mfs.mf_id !== 'string' ||
      !mfIds.has(mfs.mf_id) ||
      !Number.isInteger(mfs.amount_paise) ||
      (mfs.amount_paise as number) <= 0 ||
      frequency !== 'monthly' ||
      !VALID_MF_STATUSES.has(status) ||
      !isValidLocalDate(mfs.start_date) ||
      !isValidOptionalLocalDate(mfs.end_date) ||
      !isValidLocalDate(mfs.next_due_date)
    ) {
      throw new ValidationError('Backup contains an invalid mutual fund schedule');
    }
  }

  collectUniqueRecordIds(backup.data.mf_pending_entries ?? [], 'mf_pending_entry');
  for (const mfp of backup.data.mf_pending_entries ?? []) {
    const status = (mfp.status as string | undefined) ?? 'pending';
    if (
      typeof mfp.mf_id !== 'string' ||
      !mfIds.has(mfp.mf_id) ||
      typeof mfp.recurring_schedule_id !== 'string' ||
      !mfScheduleIds.has(mfp.recurring_schedule_id) ||
      !Number.isInteger(mfp.amount_paise) ||
      (mfp.amount_paise as number) <= 0 ||
      !VALID_MF_PENDING_STATUSES.has(status) ||
      !isValidLocalDate(mfp.scheduled_date)
    ) {
      throw new ValidationError('Backup contains an invalid mutual fund pending entry');
    }
  }

  collectUniqueRecordIds(backup.data.mf_valuations ?? [], 'mf_valuation');
  for (const mfv of backup.data.mf_valuations ?? []) {
    if (
      typeof mfv.mf_id !== 'string' ||
      !mfIds.has(mfv.mf_id) ||
      !Number.isInteger(mfv.current_value_paise) ||
      (mfv.current_value_paise as number) < 0 ||
      !Number.isInteger(mfv.total_invested_paise) ||
      (mfv.total_invested_paise as number) < 0 ||
      !isValidLocalDate(mfv.valuation_date)
    ) {
      throw new ValidationError('Backup contains an invalid mutual fund valuation');
    }
  }

  collectUniqueRecordIds(backup.data.investment_activities ?? [], 'investment_activity');
  for (const act of backup.data.investment_activities ?? []) {
    const investmentIds =
      act.module === 'fd'
        ? fdIds
        : act.module === 'rd'
          ? rdIds
          : act.module === 'mf'
            ? mfIds
            : null;
    if (
      typeof act.module !== 'string' ||
      !VALID_INVESTMENT_MODULES.has(act.module) ||
      typeof act.investment_id !== 'string' ||
      !act.investment_id.trim() ||
      !investmentIds?.has(act.investment_id) ||
      !VALID_INVESTMENT_ACTIONS.has(String(act.action)) ||
      typeof act.title !== 'string' ||
      !act.title.trim() ||
      !isValidLocalDate(act.activity_date)
    ) {
      throw new ValidationError('Backup contains an invalid investment activity');
    }
  }

  for (const setting of backup.data.app_settings) {
    if (
      !setting ||
      typeof setting !== 'object' ||
      typeof setting.key !== 'string' ||
      !setting.key.trim() ||
      typeof setting.value !== 'string'
    ) {
      throw new ValidationError('Backup contains an invalid setting entry');
    }
  }

  return backup;
}

export function parseAndValidateBackup(raw: string): BackupPayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ValidationError('Backup file is not valid JSON');
  }
  return validateBackupPayload(parsed as BackupPayload);
}

type PreparedVaultRestore = {
  shouldRestoreVault: boolean;
  categories: VaultCategoryRow[];
  items: VaultItemRow[];
  encryptedDataRows: VaultItemDataRow[];
  settings: VaultSettingRow[];
  freshKeyMetadata: VaultKeyMetadata | null;
};

async function prepareVaultRestore(
  db: DbClient,
  backup: BackupPayload,
  replaceMode = false,
): Promise<PreparedVaultRestore> {
  const hasVaultPayload =
    replaceMode ||
    (backup.data.vault_items_portable?.length ?? 0) > 0 ||
    (backup.data.vault_categories?.length ?? 0) > 0 ||
    (backup.data.vault_settings?.length ?? 0) > 0;

  if (!hasVaultPayload) {
    return {
      shouldRestoreVault: false,
      categories: [],
      items: [],
      encryptedDataRows: [],
      settings: [],
      freshKeyMetadata: null,
    };
  }

  const allKeyMeta = await listAllVaultKeyMetadata(db);
  const activeKeyMeta =
    allKeyMeta.filter((key) => key.status === 'active').sort((a, b) => b.version - a.version)[0] ??
    null;
  const existingDataRow = await db.get<{ count: number }>(
    'SELECT COUNT(*) AS count FROM vault_item_data',
  );
  const existingDataCount = existingDataRow?.count ?? 0;

  if (existingDataCount > 0 && !activeKeyMeta) {
    throw new Error(
      'Vault recovery required: existing encrypted Vault records exist, but active key metadata is missing. Existing Vault data was preserved.',
    );
  }
  if (allKeyMeta.length > 0 && !activeKeyMeta) {
    throw new Error(
      'Vault recovery required: existing Vault key metadata has no active key. Existing Vault key metadata was preserved.',
    );
  }

  if (isVaultExplicitlyLocked()) {
    throw new BackupRequiresVaultUnlockError(
      'Vault is locked. Unlock your Vault before restoring Vault data.',
    );
  }

  let wasDestUnlocked = await isVaultUnlocked();
  if (activeKeyMeta && !wasDestUnlocked) {
    let unlocked = false;
    try {
      unlocked = await unlockVaultCrypto(activeKeyMeta);
    } catch (cause) {
      const info = classifyVaultError(cause);
      if (info.recoveryRequired) {
        resetVaultSessionState('recovery_required', info);
      }
      throw new Error(
        `Vault recovery or authentication required: existing Vault key could not be unlocked (${
          cause instanceof Error ? cause.message : 'unlock failed'
        }). Existing Vault data and key metadata were preserved.`,
      );
    }
    if (!unlocked) {
      throw new ValidationError(
        'Vault authentication is required before restoring Vault data. Existing Vault data was preserved.',
      );
    }
    resetVaultSessionState('unlocked');
    wasDestUnlocked = true;
  }

  const portableItems = backup.data.vault_items_portable ?? [];

  let freshKeyMetadata: VaultKeyMetadata | null = null;
  if (!activeKeyMeta && portableItems.length > 0) {
    // Case A: fresh installation with no key metadata and no existing encrypted Vault data.
    freshKeyMetadata = await generateSafeFreshVaultKeyMetadata(db, 1);
  }

  const itemRows: VaultItemRow[] = [];
  const encryptedDataRows: VaultItemDataRow[] = [];

  try {
    for (const item of portableItems) {
      itemRows.push({
        id: item.id,
        type: item.type,
        title: item.title.trim(),
        category_id: item.category_id ?? null,
        is_archived: item.is_archived ?? 0,
        is_deleted: item.is_deleted ?? 0,
        deleted_at: item.deleted_at ?? null,
        created_at: item.created_at,
        updated_at: item.updated_at,
      });

      for (const [fieldKey, plaintext] of Object.entries(item.fields)) {
        const encrypted = await encryptVaultField(item.id, fieldKey, plaintext);
        encryptedDataRows.push({
          id: createId(),
          item_id: item.id,
          field_key: fieldKey,
          ciphertext: encrypted.ciphertext,
          iv: encrypted.iv,
          auth_tag: encrypted.authTag,
          key_version: encrypted.keyVersion,
          algorithm: encrypted.algorithm,
          created_at: item.created_at,
          updated_at: item.updated_at,
        });
      }
    }
  } catch (cause) {
    if (freshKeyMetadata) {
      try {
        await lockVaultCrypto();
      } catch {
        // Ignore lock cleanup error
      }
      resetVaultSessionState('auth_required');
    }
    throw new Error(
      `Vault restore aborted while encrypting imported fields: ${
        cause instanceof Error ? cause.message : 'encryption failed'
      }`,
    );
  }

  return {
    shouldRestoreVault: true,
    categories: backup.data.vault_categories ?? [],
    items: itemRows,
    encryptedDataRows,
    settings: backup.data.vault_settings ?? [],
    freshKeyMetadata,
  };
}

const REPLACE_CLEAR_TABLES = [
  'pending_transactions',
  'custom_sms_rules',
  'mf_pending_entries',
  'mf_recurring_schedules',
  'mf_transactions',
  'mf_valuations',
  'mutual_funds',
  'recurring_deposit_pending',
  'recurring_deposit_transactions',
  'recurring_deposits',
  'fixed_deposits',
  'investment_activities',
  'investment_modules',
  'loan_emi_entries',
  'loan_emi_schedules',
  'loan_activities',
  'loan_repayments',
  'transactions',
  'recurring_transactions',
  'monthly_budgets',
  'vault_item_data',
  'vault_items',
  'vault_categories',
  'vault_settings',
  'loans',
  'app_settings',
] as const;

export type BackupRestoreOptions = {
  mode?: 'merge' | 'replace';
  confirmed?: boolean;
};

async function clearApplicationDataForReplacement(db: DbClient): Promise<void> {
  const localSettings = (
    await db.all<{ key: string; value: string }>('SELECT key, value FROM app_settings')
  ).filter(
    (setting) =>
      isReplacePreservedDeviceSetting(setting.key) ||
      isGoogleIntegrationRuntimeSetting(setting.key),
  );

  for (const table of REPLACE_CLEAR_TABLES) {
    await db.run(`DELETE FROM ${table}`);
  }
  for (const setting of localSettings) {
    await db.run('INSERT INTO app_settings (key, value) VALUES (?, ?)', [
      setting.key,
      setting.value,
    ]);
  }
}

const ACCOUNT_REFERENCE_SETTING_KEYS = new Set<string>([
  'default_account_id',
  'default_credit_card_id',
  'last_used_account_cash',
  'last_used_account_upi',
  'last_used_account_debit_card',
  'last_used_account_credit_card',
  'last_used_account_bank_transfer',
]);

function normalizeAccountMatchText(value?: string | null): string | null {
  const trimmed = value?.trim().toLowerCase().replace(/\s+/g, ' ');
  return trimmed ? trimmed : null;
}

function hasConflictingAccountField(a: string | null, b: string | null): boolean {
  return Boolean(a && b && a !== b);
}

function pickUniqueAccountCandidate(candidates: AccountRow[]): AccountRow | null {
  if (candidates.length === 1) return candidates[0]!;
  if (candidates.length > 1) {
    const active = candidates.filter((candidate) => candidate.is_archived === 0);
    if (active.length === 1) return active[0]!;
  }
  return null;
}

type ParsedAccountMatchFields = {
  row: AccountRow;
  name: string | null;
  code: string | null;
  institution: string | null;
  last4: string | null;
};

function parseAccountMatchFields(row: AccountRow): ParsedAccountMatchFields {
  return {
    row,
    name: normalizeAccountMatchText(row.name),
    code: normalizeInstitutionCode(row.institution_code),
    institution: normalizeAccountMatchText(row.institution_name),
    last4: row.last_four_digits?.trim() || null,
  };
}

function areAccountsMetadataCompatible(
  incoming: ParsedAccountMatchFields,
  local: ParsedAccountMatchFields,
): boolean {
  if (incoming.row.type !== local.row.type) return false;
  return (
    !hasConflictingAccountField(incoming.code, local.code) &&
    !hasConflictingAccountField(incoming.institution, local.institution) &&
    !hasConflictingAccountField(incoming.last4, local.last4)
  );
}

type AccountMatchTier = (
  incoming: ParsedAccountMatchFields,
  unclaimedLocals: ParsedAccountMatchFields[],
) => ParsedAccountMatchFields[];

const ACCOUNT_MATCH_TIERS: readonly AccountMatchTier[] = [
  // Cash: exact normalized name first, then singleton cash account.
  (incoming, locals) =>
    incoming.row.type === 'cash' && incoming.name
      ? locals.filter((local) => local.row.type === 'cash' && local.name === incoming.name)
      : [],
  (incoming, locals) =>
    incoming.row.type === 'cash' ? locals.filter((local) => local.row.type === 'cash') : [],

  // Shared strongest tier: institution_code + last_four_digits (bank or credit_card).
  (incoming, locals) =>
    incoming.row.type !== 'cash' && incoming.code && incoming.last4
      ? locals.filter(
          (local) =>
            areAccountsMetadataCompatible(incoming, local) &&
            local.code === incoming.code &&
            local.last4 === incoming.last4,
        )
      : [],

  // Bank tiers (all require full metadata compatibility).
  (incoming, locals) =>
    incoming.row.type === 'bank' && incoming.code && !incoming.last4
      ? locals.filter(
          (local) => areAccountsMetadataCompatible(incoming, local) && local.code === incoming.code,
        )
      : [],
  (incoming, locals) =>
    incoming.row.type === 'bank' && incoming.institution && incoming.last4
      ? locals.filter(
          (local) =>
            areAccountsMetadataCompatible(incoming, local) &&
            local.institution === incoming.institution &&
            local.last4 === incoming.last4,
        )
      : [],
  (incoming, locals) =>
    incoming.row.type === 'bank' && incoming.name && incoming.last4
      ? locals.filter(
          (local) =>
            areAccountsMetadataCompatible(incoming, local) &&
            local.name === incoming.name &&
            local.last4 === incoming.last4,
        )
      : [],
  (incoming, locals) =>
    incoming.row.type === 'bank' && incoming.institution
      ? locals.filter(
          (local) =>
            areAccountsMetadataCompatible(incoming, local) &&
            local.institution === incoming.institution,
        )
      : [],
  (incoming, locals) =>
    incoming.row.type === 'bank' && incoming.name
      ? locals.filter(
          (local) => areAccountsMetadataCompatible(incoming, local) && local.name === incoming.name,
        )
      : [],

  // Credit card tiers (all require full metadata compatibility; never match by last_four_digits alone).
  (incoming, locals) =>
    incoming.row.type === 'credit_card' && incoming.last4 && (incoming.institution || incoming.name)
      ? locals.filter(
          (local) =>
            areAccountsMetadataCompatible(incoming, local) &&
            local.last4 === incoming.last4 &&
            ((incoming.institution && local.institution === incoming.institution) ||
              (incoming.name && local.name === incoming.name)),
        )
      : [],
  (incoming, locals) =>
    incoming.row.type === 'credit_card' && incoming.institution && incoming.name
      ? locals.filter(
          (local) =>
            areAccountsMetadataCompatible(incoming, local) &&
            local.institution === incoming.institution &&
            local.name === incoming.name,
        )
      : [],
  (incoming, locals) =>
    incoming.row.type === 'credit_card' && incoming.name && incoming.name !== 'credit card'
      ? locals.filter(
          (local) => areAccountsMetadataCompatible(incoming, local) && local.name === incoming.name,
        )
      : [],
];

function buildAccountMatchPlan(
  backupAccounts: AccountRow[],
  localAccounts: AccountRow[],
): {
  accountIdMap: Map<string, string>;
  matchedLocalByBackupId: Map<string, AccountRow>;
} {
  const accountIdMap = new Map<string, string>();
  const matchedLocalByBackupId = new Map<string, AccountRow>();
  const claimedLocalIds = new Set<string>();
  const matchedBackupIds = new Set<string>();

  const localById = new Map(localAccounts.map((local) => [local.id, local]));
  const parsedLocals = localAccounts.map(parseAccountMatchFields);
  const parsedBackups = backupAccounts.map(parseAccountMatchFields);

  // Pass 0: reserve all exact ID matches globally before any heuristic matching runs.
  for (const incoming of parsedBackups) {
    const exactLocal = localById.get(incoming.row.id);
    if (exactLocal && !claimedLocalIds.has(exactLocal.id)) {
      claimedLocalIds.add(exactLocal.id);
      matchedBackupIds.add(incoming.row.id);
      matchedLocalByBackupId.set(incoming.row.id, exactLocal);
      accountIdMap.set(incoming.row.id, exactLocal.id);
    }
  }

  // Passes 1..N: run each heuristic tier globally across remaining unmatched accounts.
  for (const tier of ACCOUNT_MATCH_TIERS) {
    const unclaimedLocals = parsedLocals.filter((local) => !claimedLocalIds.has(local.row.id));
    if (unclaimedLocals.length === 0) break;

    const proposedByBackup = new Map<string, AccountRow>();
    const contendersByLocalId = new Map<string, number>();

    for (const incoming of parsedBackups) {
      if (matchedBackupIds.has(incoming.row.id)) continue;
      const matches = tier(incoming, unclaimedLocals);
      const uniqueLocal = pickUniqueAccountCandidate(matches.map((m) => m.row));
      if (!uniqueLocal) continue;
      proposedByBackup.set(incoming.row.id, uniqueLocal);
      contendersByLocalId.set(uniqueLocal.id, (contendersByLocalId.get(uniqueLocal.id) ?? 0) + 1);
    }

    // Only commit unambiguous one-to-one matches (skip contested local accounts).
    for (const [backupId, local] of proposedByBackup.entries()) {
      if (contendersByLocalId.get(local.id) !== 1) continue;
      if (claimedLocalIds.has(local.id) || matchedBackupIds.has(backupId)) continue;
      claimedLocalIds.add(local.id);
      matchedBackupIds.add(backupId);
      matchedLocalByBackupId.set(backupId, local);
      accountIdMap.set(backupId, local.id);
    }
  }

  for (const incoming of backupAccounts) {
    if (!accountIdMap.has(incoming.id)) {
      accountIdMap.set(incoming.id, incoming.id);
    }
  }

  return { accountIdMap, matchedLocalByBackupId };
}

function mapBackupAccountId(
  accountId: string | null | undefined,
  accountIdMap: Map<string, string>,
): string | null {
  if (!accountId) return null;
  return accountIdMap.get(accountId) ?? accountId;
}

const SEEDED_DEFAULT_CATEGORIES: Record<
  'expense' | 'income',
  ReadonlyMap<string, { icon: string; sortOrder: number }>
> = {
  expense: new Map([
    ['food', { icon: 'food', sortOrder: 0 }],
    ['fuel', { icon: 'gas', sortOrder: 1 }],
    ['rent', { icon: 'home', sortOrder: 2 }],
    ['bills', { icon: 'bills', sortOrder: 3 }],
    ['shopping', { icon: 'shopping', sortOrder: 4 }],
    ['entertainment', { icon: 'entertainment', sortOrder: 5 }],
    ['travel', { icon: 'travel', sortOrder: 6 }],
    ['other', { icon: 'other', sortOrder: 7 }],
  ]),
  income: new Map([
    ['salary', { icon: 'salary', sortOrder: 0 }],
    ['investment income', { icon: 'savings', sortOrder: 1 }],
    ['refunds', { icon: 'receipt', sortOrder: 2 }],
    ['interest', { icon: 'wallet', sortOrder: 3 }],
    ['other income', { icon: 'other', sortOrder: 4 }],
  ]),
};

function normalizeCategoryMatchText(value?: string | null): string | null {
  if (!value) return null;
  const trimmed = value.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
  return trimmed ? trimmed : null;
}

function pickUniqueCategoryCandidate(candidates: CategoryRow[]): CategoryRow | null {
  if (candidates.length === 1) return candidates[0]!;
  if (candidates.length > 1) {
    const active = candidates.filter((candidate) => candidate.is_archived === 0);
    if (active.length === 1) return active[0]!;
  }
  return null;
}

type ParsedCategoryMatchFields = {
  row: CategoryRow;
  name: string | null;
  kind: string;
  icon: string | null;
  sortOrder: number;
  matchesSeededIcon: boolean;
  isExactSeededDefault: boolean;
  isSeededIdentity: boolean;
  isCustomSlot: boolean;
};

const MAX_SEEDED_SORT_ORDER: Record<'expense' | 'income', number> = {
  expense: 7,
  income: 4,
};

function parseCategoryMatchFields(row: CategoryRow): ParsedCategoryMatchFields {
  const name = normalizeCategoryMatchText(row.name);
  const kind = row.kind;
  const icon = normalizeCategoryMatchText(row.icon);
  const sortOrder = row.sort_order ?? -1;
  const maxSeeded =
    kind === 'income' ? MAX_SEEDED_SORT_ORDER.income : MAX_SEEDED_SORT_ORDER.expense;
  const defaultMap =
    kind === 'income' ? SEEDED_DEFAULT_CATEGORIES.income : SEEDED_DEFAULT_CATEGORIES.expense;
  const spec = name ? defaultMap.get(name) : undefined;
  const matchesSeededIcon = Boolean(spec && icon === spec.icon);
  const matchesSeededSort = Boolean(spec && sortOrder === spec.sortOrder);
  // Seeded default identity: matches known default name AND either its seeded icon or its seeded sort slot.
  // User-created custom categories get sort_order = MAX(sort_order) + 1 (> maxSeeded), so a custom category
  // sharing a default name with a different icon stays distinct.
  const isExactSeededDefault = Boolean(spec && matchesSeededIcon && matchesSeededSort);
  const isSeededIdentity = Boolean(spec && (matchesSeededIcon || matchesSeededSort));
  const isCustomSlot = sortOrder > maxSeeded;
  return {
    row,
    name,
    kind,
    icon,
    sortOrder,
    matchesSeededIcon,
    isExactSeededDefault,
    isSeededIdentity,
    isCustomSlot,
  };
}

type CategoryMatchTier = (
  incoming: ParsedCategoryMatchFields,
  unclaimedLocals: ParsedCategoryMatchFields[],
) => ParsedCategoryMatchFields[];

const CATEGORY_MATCH_TIERS: readonly CategoryMatchTier[] = [
  // Tier 1: Exact seeded default identity (kind + normalized name + seeded icon + seeded sort_order).
  (incoming, locals) =>
    incoming.isExactSeededDefault && incoming.name
      ? locals.filter(
          (local) =>
            local.kind === incoming.kind &&
            local.isExactSeededDefault &&
            local.name === incoming.name,
        )
      : [],

  // Tier 2: Seeded default identity (kind + normalized name + either seeded icon or seeded sort_order).
  // Handles seeded defaults whose icon or sort_order was edited on one device without colliding with custom slots.
  (incoming, locals) =>
    incoming.isSeededIdentity && incoming.name && !incoming.isCustomSlot
      ? locals.filter(
          (local) =>
            local.kind === incoming.kind &&
            local.isSeededIdentity &&
            !local.isCustomSlot &&
            local.name === incoming.name,
        )
      : [],

  // Tier 3: Custom/non-default categories with matching kind + normalized name + icon + sort_order.
  (incoming, locals) =>
    incoming.name && incoming.icon && (!incoming.isSeededIdentity || incoming.isCustomSlot)
      ? locals.filter(
          (local) =>
            local.kind === incoming.kind &&
            (!local.isSeededIdentity || local.isCustomSlot) &&
            local.name === incoming.name &&
            local.icon === incoming.icon &&
            local.sortOrder === incoming.sortOrder,
        )
      : [],

  // Tier 4: Same kind + normalized name + icon (handles sort_order drift across devices/restores).
  // Intentionally no name-only fallback: matching solely on (kind, normalized name) without icon or
  // seeded identity evidence could wrongly merge two distinct user-created categories.
  (incoming, locals) =>
    incoming.name && incoming.icon
      ? locals.filter(
          (local) =>
            local.kind === incoming.kind &&
            local.name === incoming.name &&
            local.icon === incoming.icon,
        )
      : [],
];

function buildCategoryMatchPlan(
  backupCategories: CategoryRow[],
  localCategories: CategoryRow[],
): {
  categoryIdMap: Map<string, string>;
  matchedLocalByBackupId: Map<string, CategoryRow>;
} {
  const categoryIdMap = new Map<string, string>();
  const matchedLocalByBackupId = new Map<string, CategoryRow>();
  const claimedLocalIds = new Set<string>();
  const matchedBackupIds = new Set<string>();

  const localById = new Map(localCategories.map((local) => [local.id, local]));
  const parsedLocals = localCategories.map(parseCategoryMatchFields);
  const parsedBackups = backupCategories.map(parseCategoryMatchFields);

  // Pass 0: reserve all exact ID matches globally when kind matches (never merge income with expense).
  for (const incoming of parsedBackups) {
    const exactLocal = localById.get(incoming.row.id);
    if (exactLocal && exactLocal.kind === incoming.kind && !claimedLocalIds.has(exactLocal.id)) {
      claimedLocalIds.add(exactLocal.id);
      matchedBackupIds.add(incoming.row.id);
      matchedLocalByBackupId.set(incoming.row.id, exactLocal);
      categoryIdMap.set(incoming.row.id, exactLocal.id);
    }
  }

  // Passes 1..N: run each heuristic tier globally across remaining unmatched categories.
  for (const tier of CATEGORY_MATCH_TIERS) {
    const unclaimedLocals = parsedLocals.filter((local) => !claimedLocalIds.has(local.row.id));
    if (unclaimedLocals.length === 0) break;

    const proposedByBackup = new Map<string, CategoryRow>();
    const contendersByLocalId = new Map<string, number>();

    for (const incoming of parsedBackups) {
      if (matchedBackupIds.has(incoming.row.id)) continue;
      const matches = tier(incoming, unclaimedLocals);
      const uniqueLocal = pickUniqueCategoryCandidate(matches.map((m) => m.row));
      if (!uniqueLocal) continue;
      proposedByBackup.set(incoming.row.id, uniqueLocal);
      contendersByLocalId.set(uniqueLocal.id, (contendersByLocalId.get(uniqueLocal.id) ?? 0) + 1);
    }

    // Only commit unambiguous one-to-one matches (skip contested local categories).
    for (const [backupId, local] of proposedByBackup.entries()) {
      if (contendersByLocalId.get(local.id) !== 1) continue;
      if (claimedLocalIds.has(local.id) || matchedBackupIds.has(backupId)) continue;
      claimedLocalIds.add(local.id);
      matchedBackupIds.add(backupId);
      matchedLocalByBackupId.set(backupId, local);
      categoryIdMap.set(backupId, local.id);
    }
  }

  for (const incoming of backupCategories) {
    if (!categoryIdMap.has(incoming.id)) {
      categoryIdMap.set(incoming.id, incoming.id);
    }
  }

  return { categoryIdMap, matchedLocalByBackupId };
}

function mapBackupCategoryId(
  categoryId: string | null | undefined,
  categoryIdMap: Map<string, string>,
): string | null {
  if (!categoryId) return null;
  return categoryIdMap.get(categoryId) ?? categoryId;
}

/**
 * Safely merges demonstrably identical duplicate categories already present in the database
 * without losing any dependent records.
 *
 * Categories are grouped ONLY when they share:
 * - exact same `kind` ('expense' or 'income')
 * - exact same normalized `name`
 * - AND strong identity evidence:
 *   1. Identical non-empty normalized `icon`, OR
 *   2. Both are seeded default identities for the same default slot (!isCustomSlot).
 *
 * Ambiguous categories that only share a name (e.g., different icons or custom slot vs default)
 * are preserved untouched.
 *
 * Returns a map of `removedDuplicateCategoryId -> survivingCategoryId`.
 */
export async function deduplicateCategoriesInTransaction(
  transactionDb: DbClient,
  options: { preferredIds?: ReadonlySet<string> } = {},
): Promise<Map<string, string>> {
  const allCategories = await transactionDb.all<CategoryRow>('SELECT * FROM categories');
  const parsed = allCategories.map(parseCategoryMatchFields);

  // Build strict identity buckets:
  // - Seeded buckets require kind + normalized name + seeded icon (not just sort_order) so a custom
  //   category sharing a default name and sort slot with a different icon is NEVER merged.
  // - Metadata buckets require identical kind + normalized name + normalized icon.
  const buckets = new Map<string, ParsedCategoryMatchFields[]>();
  for (const item of parsed) {
    if (!item.name) continue;
    let key: string | null = null;
    if (item.matchesSeededIcon && !item.isCustomSlot) {
      key = `seeded|${item.kind}|${item.name}`;
    } else if (item.icon) {
      key = `meta|${item.kind}|${item.name}|${item.icon}`;
    }
    if (!key) continue;
    const list = buckets.get(key) ?? [];
    list.push(item);
    buckets.set(key, list);
  }

  const preferredIds = options.preferredIds ?? new Set<string>();
  const remappedIds = new Map<string, string>();

  const refCountCache = new Map<string, number>();
  const getReferenceCount = async (categoryId: string): Promise<number> => {
    const cached = refCountCache.get(categoryId);
    if (cached !== undefined) return cached;
    const [txRow, pendingRow, recurringRow, ruleRow, budgetRow] = await Promise.all([
      transactionDb.get<{ count: number }>(
        'SELECT COUNT(*) AS count FROM transactions WHERE category_id = ?',
        [categoryId],
      ),
      transactionDb.get<{ count: number }>(
        'SELECT COUNT(*) AS count FROM pending_transactions WHERE category_id = ?',
        [categoryId],
      ),
      transactionDb.get<{ count: number }>(
        'SELECT COUNT(*) AS count FROM recurring_transactions WHERE category_id = ?',
        [categoryId],
      ),
      transactionDb.get<{ count: number }>(
        'SELECT COUNT(*) AS count FROM custom_sms_rules WHERE category_id = ?',
        [categoryId],
      ),
      transactionDb.get<{ count: number }>(
        'SELECT COUNT(*) AS count FROM monthly_budgets WHERE category_id = ?',
        [categoryId],
      ),
    ]);
    const total =
      (txRow?.count ?? 0) +
      (pendingRow?.count ?? 0) +
      (recurringRow?.count ?? 0) +
      (ruleRow?.count ?? 0) +
      (budgetRow?.count ?? 0);
    refCountCache.set(categoryId, total);
    return total;
  };

  for (const group of buckets.values()) {
    if (group.length < 2) continue;

    // For seeded buckets, only merge rows whose icons don't conflict with another non-seeded icon.
    // Every row in a `meta|kind|name|icon` bucket already shares identical kind, name, and icon.
    const scored = await Promise.all(
      group.map(async (entry) => ({
        entry,
        isPreferred: preferredIds.has(entry.row.id) ? 1 : 0,
        isActive: entry.row.is_archived === 0 ? 1 : 0,
        isExactSeeded: entry.isExactSeededDefault ? 1 : 0,
        refCount: await getReferenceCount(entry.row.id),
      })),
    );

    scored.sort((a, b) => {
      if (a.isPreferred !== b.isPreferred) return b.isPreferred - a.isPreferred;
      if (a.isActive !== b.isActive) return b.isActive - a.isActive;
      if (a.isExactSeeded !== b.isExactSeeded) return b.isExactSeeded - a.isExactSeeded;
      if (a.refCount !== b.refCount) return b.refCount - a.refCount;
      const createdCmp = (a.entry.row.created_at ?? '').localeCompare(b.entry.row.created_at ?? '');
      if (createdCmp !== 0) return createdCmp;
      return a.entry.row.id.localeCompare(b.entry.row.id);
    });

    const survivor = scored[0]!.entry.row;
    for (let index = 1; index < scored.length; index += 1) {
      const duplicate = scored[index]!.entry.row;
      if (duplicate.id === survivor.id) continue;

      // Inspect monthly_budgets BEFORE modifying any references so conflicting amounts
      // (same year_month, different amount_paise) are never silently discarded.
      const duplicateBudgets = await transactionDb.all<BudgetRow>(
        'SELECT * FROM monthly_budgets WHERE category_id = ?',
        [duplicate.id],
      );
      const budgetPairs: { dupBudget: BudgetRow; survivorBudget: BudgetRow | undefined }[] = [];
      let hasConflictingBudget = false;
      for (const dupBudget of duplicateBudgets) {
        const survivorBudget = await transactionDb.get<BudgetRow>(
          'SELECT * FROM monthly_budgets WHERE category_id = ? AND year_month = ?',
          [survivor.id, dupBudget.year_month],
        );
        if (survivorBudget && survivorBudget.amount_paise !== dupBudget.amount_paise) {
          hasConflictingBudget = true;
          break;
        }
        budgetPairs.push({ dupBudget, survivorBudget });
      }
      if (hasConflictingBudget) {
        // Preserve both categories and their distinct budgets intact for manual review.
        continue;
      }

      // Remap all foreign-key references across every category-dependent table.
      await transactionDb.run('UPDATE transactions SET category_id = ? WHERE category_id = ?', [
        survivor.id,
        duplicate.id,
      ]);
      await transactionDb.run(
        'UPDATE pending_transactions SET category_id = ? WHERE category_id = ?',
        [survivor.id, duplicate.id],
      );
      await transactionDb.run(
        'UPDATE recurring_transactions SET category_id = ? WHERE category_id = ?',
        [survivor.id, duplicate.id],
      );
      await transactionDb.run('UPDATE custom_sms_rules SET category_id = ? WHERE category_id = ?', [
        survivor.id,
        duplicate.id,
      ]);

      // Consolidate monthly_budgets respecting UNIQUE(category_id, year_month).
      // Any overlapping year_month here has identical amount_paise.
      for (const { dupBudget, survivorBudget } of budgetPairs) {
        if (survivorBudget) {
          const earliestCreatedAt =
            dupBudget.created_at &&
            survivorBudget.created_at &&
            dupBudget.created_at < survivorBudget.created_at
              ? dupBudget.created_at
              : survivorBudget.created_at;
          const latestUpdatedAt =
            dupBudget.updated_at &&
            survivorBudget.updated_at &&
            dupBudget.updated_at > survivorBudget.updated_at
              ? dupBudget.updated_at
              : survivorBudget.updated_at;
          await transactionDb.run(
            'UPDATE monthly_budgets SET created_at = ?, updated_at = ? WHERE id = ?',
            [earliestCreatedAt, latestUpdatedAt, survivorBudget.id],
          );
          await transactionDb.run('DELETE FROM monthly_budgets WHERE id = ?', [dupBudget.id]);
        } else {
          await transactionDb.run('UPDATE monthly_budgets SET category_id = ? WHERE id = ?', [
            survivor.id,
            dupBudget.id,
          ]);
        }
      }

      await transactionDb.run('DELETE FROM categories WHERE id = ?', [duplicate.id]);
      remappedIds.set(duplicate.id, survivor.id);
    }
  }

  return remappedIds;
}

export async function restoreBackup(
  db: DbClient,
  backup: BackupPayload,
  options: BackupRestoreOptions = {},
): Promise<void> {
  validateBackupPayload(backup);
  const replaceMode = options.mode === 'replace';
  if (replaceMode && options.confirmed !== true) {
    throw new ValidationError('Explicit confirmation is required before replacing local data.');
  }
  const preparedVault = await prepareVaultRestore(db, backup, replaceMode);

  try {
    await db.withExclusiveTransaction(async (transactionDb) => {
      if (replaceMode) {
        await clearApplicationDataForReplacement(transactionDb);
      }

      // Accounts are always reconciled in both merge and replace modes:
      // - Matched local accounts are updated (replace mode uses backup values; merge preserves local overrides).
      // - Unmatched backup accounts are inserted.
      // - Local accounts absent from the backup are NEVER deleted.
      const localAccounts = await transactionDb.all<AccountRow>('SELECT * FROM accounts');
      const { accountIdMap, matchedLocalByBackupId } = buildAccountMatchPlan(
        backup.data.accounts,
        localAccounts,
      );

      for (const row of backup.data.accounts) {
        const institutionCode = normalizeInstitutionCode(row.institution_code);
        const institutionName = normalizeInstitutionName(row.institution_name);
        const lastFourDigits = validateLastFourDigits(row.last_four_digits);
        const incomingIsCard = row.type === 'credit_card';
        const incomingClosingDay = incomingIsCard ? row.billing_cycle_closing_day : null;
        const incomingDueDay = incomingIsCard ? row.payment_due_day : null;
        const incomingAdvanceEnabled = incomingIsCard ? row.advance_reminder_enabled : 0;
        const incomingReminderDays = incomingIsCard ? row.reminder_days_before : 3;
        const incomingDueDateEnabled = incomingIsCard ? row.due_date_reminder_enabled : 0;

        const matchedLocal = matchedLocalByBackupId.get(row.id) ?? null;

        if (matchedLocal) {
          if (replaceMode) {
            await transactionDb.run(
              `UPDATE accounts SET
                 name = ?,
                 type = ?,
                 opening_balance_paise = ?,
                 credit_limit_paise = ?,
                 is_archived = ?,
                 institution_code = ?,
                 institution_name = ?,
                 last_four_digits = ?,
                 billing_cycle_closing_day = ?,
                 payment_due_day = ?,
                 advance_reminder_enabled = ?,
                 reminder_days_before = ?,
                 due_date_reminder_enabled = ?,
                 updated_at = ?
               WHERE id = ?`,
              [
                row.name,
                row.type,
                row.opening_balance_paise,
                row.credit_limit_paise ?? null,
                row.is_archived ?? 0,
                institutionCode,
                institutionName,
                lastFourDigits,
                incomingClosingDay,
                incomingDueDay,
                incomingAdvanceEnabled,
                incomingReminderDays,
                incomingDueDateEnabled,
                row.updated_at,
                matchedLocal.id,
              ],
            );
          } else {
            const localIsCard = matchedLocal.type === 'credit_card';
            const hasLocalBillingConfig =
              localIsCard &&
              (matchedLocal.billing_cycle_closing_day !== null ||
                matchedLocal.payment_due_day !== null ||
                matchedLocal.advance_reminder_enabled === 1 ||
                matchedLocal.due_date_reminder_enabled === 1);
            const mergedClosingDay = localIsCard
              ? hasLocalBillingConfig
                ? matchedLocal.billing_cycle_closing_day
                : incomingClosingDay
              : null;
            const mergedDueDay = localIsCard
              ? hasLocalBillingConfig
                ? matchedLocal.payment_due_day
                : incomingDueDay
              : null;
            const mergedAdvanceEnabled = localIsCard
              ? hasLocalBillingConfig
                ? matchedLocal.advance_reminder_enabled
                : incomingAdvanceEnabled
              : 0;
            const mergedReminderDays = localIsCard
              ? hasLocalBillingConfig
                ? matchedLocal.reminder_days_before
                : incomingReminderDays
              : 3;
            const mergedDueDateEnabled = localIsCard
              ? hasLocalBillingConfig
                ? matchedLocal.due_date_reminder_enabled
                : incomingDueDateEnabled
              : 0;
            await transactionDb.run(
              `UPDATE accounts SET
                 opening_balance_paise = ?,
                 credit_limit_paise = ?,
                 institution_code = ?,
                 institution_name = ?,
                 last_four_digits = ?,
                 billing_cycle_closing_day = ?,
                 payment_due_day = ?,
                 advance_reminder_enabled = ?,
                 reminder_days_before = ?,
                 due_date_reminder_enabled = ?,
                 updated_at = ?
               WHERE id = ?`,
              [
                row.opening_balance_paise,
                matchedLocal.credit_limit_paise ?? row.credit_limit_paise ?? null,
                normalizeInstitutionCode(matchedLocal.institution_code) ?? institutionCode,
                normalizeInstitutionName(matchedLocal.institution_name) ?? institutionName,
                matchedLocal.last_four_digits?.trim() || lastFourDigits,
                mergedClosingDay,
                mergedDueDay,
                mergedAdvanceEnabled,
                mergedReminderDays,
                mergedDueDateEnabled,
                row.updated_at,
                matchedLocal.id,
              ],
            );
          }
          continue;
        }

        await transactionDb.run(
          `INSERT INTO accounts (
             id, name, type, opening_balance_paise, credit_limit_paise, is_archived,
             institution_code, institution_name, last_four_digits,
             billing_cycle_closing_day, payment_due_day, advance_reminder_enabled,
             reminder_days_before, due_date_reminder_enabled,
             created_at, updated_at
           )
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             name = excluded.name,
             type = excluded.type,
             opening_balance_paise = excluded.opening_balance_paise,
             credit_limit_paise = excluded.credit_limit_paise,
             is_archived = excluded.is_archived,
             institution_code = excluded.institution_code,
             institution_name = excluded.institution_name,
             last_four_digits = excluded.last_four_digits,
             billing_cycle_closing_day = excluded.billing_cycle_closing_day,
             payment_due_day = excluded.payment_due_day,
             advance_reminder_enabled = excluded.advance_reminder_enabled,
             reminder_days_before = excluded.reminder_days_before,
             due_date_reminder_enabled = excluded.due_date_reminder_enabled,
             created_at = excluded.created_at,
             updated_at = excluded.updated_at`,
          [
            row.id,
            row.name,
            row.type,
            row.opening_balance_paise,
            row.credit_limit_paise ?? null,
            row.is_archived ?? 0,
            institutionCode,
            institutionName,
            lastFourDigits,
            incomingClosingDay,
            incomingDueDay,
            incomingAdvanceEnabled,
            incomingReminderDays,
            incomingDueDateEnabled,
            row.created_at,
            row.updated_at,
          ],
        );
      }

      // Categories are always reconciled in both merge and replace modes:
      // - Exact ID + kind matches first, then seeded identity, then (kind, name, icon, sort_order),
      //   then (kind, name, icon). No name-only matching is performed.
      // - Matched local categories are updated (replace mode uses backup values; merge preserves local overrides).
      // - Unmatched backup categories are inserted.
      // - Local categories absent from the backup are NEVER deleted.
      const localCategories = await transactionDb.all<CategoryRow>('SELECT * FROM categories');
      const { categoryIdMap, matchedLocalByBackupId: matchedLocalCategoryByBackupId } =
        buildCategoryMatchPlan(backup.data.categories, localCategories);

      for (const row of backup.data.categories) {
        const matchedLocal = matchedLocalCategoryByBackupId.get(row.id) ?? null;
        if (matchedLocal) {
          if (replaceMode) {
            await transactionDb.run(
              `UPDATE categories SET
                 name = ?,
                 kind = ?,
                 icon = ?,
                 color = ?,
                 is_archived = ?,
                 sort_order = ?,
                 updated_at = ?
               WHERE id = ?`,
              [
                row.name,
                row.kind,
                row.icon,
                row.color,
                row.is_archived ?? 0,
                row.sort_order ?? 0,
                row.updated_at,
                matchedLocal.id,
              ],
            );
          } else {
            await transactionDb.run(
              `UPDATE categories SET
                 icon = ?,
                 color = ?,
                 is_archived = ?,
                 sort_order = ?,
                 updated_at = ?
               WHERE id = ?`,
              [
                matchedLocal.icon || row.icon,
                matchedLocal.color || row.color,
                matchedLocal.is_archived ?? row.is_archived ?? 0,
                matchedLocal.sort_order ?? row.sort_order ?? 0,
                row.updated_at,
                matchedLocal.id,
              ],
            );
          }
          continue;
        }
        await transactionDb.run(
          `INSERT INTO categories (id, name, kind, icon, color, is_archived, sort_order, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             name = excluded.name,
             kind = excluded.kind,
             icon = excluded.icon,
             color = excluded.color,
             is_archived = excluded.is_archived,
             sort_order = excluded.sort_order,
             created_at = excluded.created_at,
             updated_at = excluded.updated_at`,
          [
            row.id,
            row.name,
            row.kind,
            row.icon,
            row.color,
            row.is_archived ?? 0,
            row.sort_order ?? 0,
            row.created_at,
            row.updated_at,
          ],
        );
      }

      // Safely clean up any pre-existing confirmed duplicate categories (same kind, normalized name,
      // and either identical icon or same seeded default icon) and fold their IDs into categoryIdMap
      // so every dependent record restored below references the surviving category ID.
      // Pass final local IDs from categoryIdMap.values() so reconciled backup targets survive in replace mode.
      const preferredCategoryIds = new Set(categoryIdMap.values());
      const dedupedCategoryRemap = await deduplicateCategoriesInTransaction(transactionDb, {
        preferredIds: preferredCategoryIds,
      });
      if (dedupedCategoryRemap.size > 0) {
        for (const [backupId, mappedLocalId] of categoryIdMap.entries()) {
          const finalId = dedupedCategoryRemap.get(mappedLocalId);
          if (finalId) {
            categoryIdMap.set(backupId, finalId);
          }
        }
      }

      for (const row of backup.data.custom_sms_rules ?? []) {
        await transactionDb.run(
          `INSERT INTO custom_sms_rules (
             id, name, keyword, match_type, category_id, transaction_type, priority,
             is_enabled, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             name = excluded.name,
             keyword = excluded.keyword,
             match_type = excluded.match_type,
             category_id = excluded.category_id,
             transaction_type = excluded.transaction_type,
             priority = excluded.priority,
             is_enabled = excluded.is_enabled,
             created_at = excluded.created_at,
             updated_at = excluded.updated_at`,
          [
            row.id,
            row.name,
            row.keyword,
            row.match_type,
            mapBackupCategoryId(row.category_id, categoryIdMap)!,
            row.transaction_type ?? null,
            row.priority,
            row.is_enabled,
            row.created_at,
            row.updated_at,
          ],
        );
      }

      for (const row of backup.data.loans) {
        await transactionDb.run(
          `INSERT INTO loans (id, direction, person_name, principal_paise, local_date, due_date, account_id, notes, created_at, updated_at, is_settled)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             direction = excluded.direction,
             person_name = excluded.person_name,
             principal_paise = excluded.principal_paise,
             local_date = excluded.local_date,
             due_date = excluded.due_date,
             account_id = excluded.account_id,
             notes = excluded.notes,
             created_at = excluded.created_at,
             updated_at = excluded.updated_at,
             is_settled = excluded.is_settled`,
          [
            row.id,
            row.direction,
            row.person_name,
            row.principal_paise,
            row.local_date,
            row.due_date ?? null,
            mapBackupAccountId(row.account_id, accountIdMap)!,
            row.notes ?? null,
            row.created_at,
            row.updated_at,
            row.is_settled ?? 0,
          ],
        );
      }

      for (const row of backup.data.loan_emi_schedules ?? []) {
        await transactionDb.run(
          `INSERT INTO loan_emi_schedules (
            id, loan_id, amount_paise, frequency, start_date, next_due_date,
            on_day_notification, advance_notification, advance_days, is_active,
            generated_through, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            loan_id = excluded.loan_id,
            amount_paise = excluded.amount_paise,
            frequency = excluded.frequency,
            start_date = excluded.start_date,
            next_due_date = excluded.next_due_date,
            on_day_notification = excluded.on_day_notification,
            advance_notification = excluded.advance_notification,
            advance_days = excluded.advance_days,
            is_active = excluded.is_active,
            generated_through = excluded.generated_through,
            created_at = excluded.created_at,
            updated_at = excluded.updated_at`,
          [
            row.id,
            row.loan_id,
            row.amount_paise,
            row.frequency,
            row.start_date,
            row.next_due_date,
            row.on_day_notification,
            row.advance_notification,
            row.advance_days,
            row.is_active,
            row.generated_through ?? null,
            row.created_at,
            row.updated_at,
          ],
        );
      }

      for (const row of backup.data.loan_emi_entries ?? []) {
        await transactionDb.run(
          `INSERT INTO loan_emi_entries (
            id, loan_id, schedule_id, stable_key, scheduled_date, amount_paise,
            instalment_count, period_start_date, period_end_date, is_consolidated, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            loan_id = excluded.loan_id,
            schedule_id = excluded.schedule_id,
            stable_key = excluded.stable_key,
            scheduled_date = excluded.scheduled_date,
            amount_paise = excluded.amount_paise,
            instalment_count = excluded.instalment_count,
            period_start_date = excluded.period_start_date,
            period_end_date = excluded.period_end_date,
            is_consolidated = excluded.is_consolidated,
            created_at = excluded.created_at`,
          [
            row.id,
            row.loan_id,
            row.schedule_id,
            row.stable_key,
            row.scheduled_date,
            row.amount_paise,
            row.instalment_count,
            row.period_start_date,
            row.period_end_date,
            row.is_consolidated,
            row.created_at,
          ],
        );
      }

      for (const row of backup.data.loan_activities ?? []) {
        await transactionDb.run(
          `INSERT INTO loan_activities (
            id, loan_id, kind, amount_paise, local_date, note, account_id,
            legacy_transaction_id, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            loan_id = excluded.loan_id,
            kind = excluded.kind,
            amount_paise = excluded.amount_paise,
            local_date = excluded.local_date,
            note = excluded.note,
            account_id = excluded.account_id,
            legacy_transaction_id = excluded.legacy_transaction_id,
            created_at = excluded.created_at`,
          [
            row.id,
            row.loan_id,
            row.kind,
            row.amount_paise,
            row.local_date,
            row.note ?? null,
            mapBackupAccountId(row.account_id, accountIdMap),
            row.legacy_transaction_id,
            row.created_at,
          ],
        );
      }

      // Pass 1 for fixed_deposits: upsert with null reinvestment links.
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
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            bank_name = excluded.bank_name,
            principal_paise = excluded.principal_paise,
            interest_rate = excluded.interest_rate,
            start_date = excluded.start_date,
            tenure_years = excluded.tenure_years,
            tenure_months = excluded.tenure_months,
            tenure_days = excluded.tenure_days,
            maturity_date = excluded.maturity_date,
            payout_type = excluded.payout_type,
            compounding_frequency = excluded.compounding_frequency,
            created_at = excluded.created_at,
            updated_at = excluded.updated_at,
            closure_date = excluded.closure_date,
            closure_interest_rate = excluded.closure_interest_rate,
            closure_penalty_paise = excluded.closure_penalty_paise,
            closure_actual_amount_paise = excluded.closure_actual_amount_paise,
            closure_estimated_amount_paise = excluded.closure_estimated_amount_paise,
            closure_accrued_interest_paise = excluded.closure_accrued_interest_paise,
            closure_paid_interest_paise = excluded.closure_paid_interest_paise,
            closure_notes = excluded.closure_notes,
            reinvested_to_id = NULL,
            reinvested_from_id = NULL,
            reinvested_amount_paise = excluded.reinvested_amount_paise,
            retained_proceeds_paise = excluded.retained_proceeds_paise,
            notes = excluded.notes`,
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
            null,
            null,
            row.reinvested_amount_paise ?? null,
            row.retained_proceeds_paise ?? null,
            row.notes ?? null,
          ],
        );
      }

      // Pass 2 for fixed_deposits: restore reinvestment links safely.
      for (const row of backup.data.fixed_deposits ?? []) {
        await transactionDb.run(
          `UPDATE fixed_deposits SET reinvested_to_id = ?, reinvested_from_id = ? WHERE id = ?`,
          [row.reinvested_to_id ?? null, row.reinvested_from_id ?? null, row.id],
        );
      }

      // Pass 1 for transactions: upsert with linked_transaction_id = NULL because self-FK is non-deferrable.
      for (const row of backup.data.transactions) {
        const canonicalDatetime =
          row.transaction_datetime ??
          (row.local_date
            ? `${row.local_date}T${row.local_time ? row.local_time.padStart(8, '0') : '00:00:00'}`
            : null);
        await transactionDb.run(
          `INSERT INTO transactions (
            id, type, amount_paise, category_id, account_id, counterparty_account_id, payment_method,
            local_date, note, merchant, loan_id, linked_transaction_id, created_at, updated_at, local_time,
            transaction_datetime, sms_fingerprint, sms_reference_hash, source_fingerprint,
            reference_hmac, dedupe_key
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            type = excluded.type,
            amount_paise = excluded.amount_paise,
            category_id = excluded.category_id,
            account_id = excluded.account_id,
            counterparty_account_id = excluded.counterparty_account_id,
            payment_method = excluded.payment_method,
            local_date = excluded.local_date,
            note = excluded.note,
            merchant = excluded.merchant,
            loan_id = excluded.loan_id,
            linked_transaction_id = NULL,
            created_at = excluded.created_at,
            updated_at = excluded.updated_at,
            local_time = excluded.local_time,
            transaction_datetime = excluded.transaction_datetime,
            sms_fingerprint = excluded.sms_fingerprint,
            sms_reference_hash = excluded.sms_reference_hash,
            source_fingerprint = excluded.source_fingerprint,
            reference_hmac = excluded.reference_hmac,
            dedupe_key = excluded.dedupe_key`,
          [
            row.id,
            row.type,
            row.amount_paise,
            mapBackupCategoryId(row.category_id, categoryIdMap),
            mapBackupAccountId(row.account_id, accountIdMap),
            mapBackupAccountId(row.counterparty_account_id, accountIdMap),
            row.payment_method ?? null,
            row.local_date,
            row.note ?? null,
            sanitizeMerchantForPersistence(row.merchant, null, { allowVpaMerchant: true }),
            row.loan_id ?? null,
            null,
            row.created_at,
            row.updated_at,
            row.local_time ?? null,
            canonicalDatetime,
            row.sms_fingerprint ?? null,
            row.sms_reference_hash ?? null,
            row.source_fingerprint ?? null,
            row.reference_hmac ?? null,
            row.dedupe_key ?? null,
          ],
        );
      }

      // Pass 2 for transactions: apply backup linked_transaction_id (including explicit nulls).
      for (const row of backup.data.transactions) {
        await transactionDb.run(`UPDATE transactions SET linked_transaction_id = ? WHERE id = ?`, [
          row.linked_transaction_id ?? null,
          row.id,
        ]);
      }

      for (const row of backup.data.pending_transactions ?? []) {
        await transactionDb.run(
          `INSERT INTO pending_transactions (
             id, fingerprint, reference_id, masked_account, suggested_type, amount_paise,
             local_date, local_time, transaction_datetime, merchant, payment_method, confidence,
             category_id, account_id, counterparty_account_id, linked_transaction_id, status,
             transaction_id, created_at, updated_at, institution_code, sms_reference_hash,
             source, reference_hmac, dedupe_key
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             fingerprint = excluded.fingerprint,
             reference_id = excluded.reference_id,
             masked_account = excluded.masked_account,
             suggested_type = excluded.suggested_type,
             amount_paise = excluded.amount_paise,
             local_date = excluded.local_date,
             local_time = excluded.local_time,
             transaction_datetime = excluded.transaction_datetime,
             merchant = excluded.merchant,
             payment_method = excluded.payment_method,
             confidence = excluded.confidence,
             category_id = excluded.category_id,
             account_id = excluded.account_id,
             counterparty_account_id = excluded.counterparty_account_id,
             linked_transaction_id = excluded.linked_transaction_id,
             status = excluded.status,
             transaction_id = excluded.transaction_id,
             created_at = excluded.created_at,
             updated_at = excluded.updated_at,
             institution_code = excluded.institution_code,
             sms_reference_hash = excluded.sms_reference_hash,
             source = excluded.source,
             reference_hmac = excluded.reference_hmac,
             dedupe_key = excluded.dedupe_key`,
          [
            row.id,
            row.fingerprint,
            row.reference_id,
            row.masked_account,
            row.suggested_type,
            row.amount_paise,
            row.local_date,
            row.local_time,
            row.transaction_datetime,
            sanitizeMerchantForPersistence(row.merchant, null, { allowVpaMerchant: true }),
            row.payment_method,
            row.confidence,
            mapBackupCategoryId(row.category_id, categoryIdMap),
            mapBackupAccountId(row.account_id, accountIdMap),
            mapBackupAccountId(row.counterparty_account_id, accountIdMap),
            row.linked_transaction_id,
            row.status,
            row.transaction_id,
            row.created_at,
            row.updated_at,
            row.institution_code,
            row.sms_reference_hash,
            row.source,
            row.reference_hmac,
            row.dedupe_key,
          ],
        );
      }

      for (const row of backup.data.loan_repayments) {
        await transactionDb.run(
          `INSERT INTO loan_repayments (
            id, loan_id, amount_paise, local_date, account_id, note, transaction_id, emi_entry_id, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             loan_id = excluded.loan_id,
             amount_paise = excluded.amount_paise,
             local_date = excluded.local_date,
             account_id = excluded.account_id,
             note = excluded.note,
             transaction_id = excluded.transaction_id,
             emi_entry_id = excluded.emi_entry_id,
             created_at = excluded.created_at`,
          [
            row.id,
            row.loan_id,
            row.amount_paise,
            row.local_date,
            mapBackupAccountId(row.account_id, accountIdMap),
            row.note ?? null,
            row.transaction_id,
            row.emi_entry_id ?? null,
            row.created_at,
          ],
        );
      }

      // Reconcile monthly_budgets respecting both PK id and UNIQUE(category_id, year_month).
      for (const row of backup.data.monthly_budgets) {
        const mappedCategoryId = mapBackupCategoryId(row.category_id, categoryIdMap)!;
        const existingByCombo = await transactionDb.get<{ id: string }>(
          'SELECT id FROM monthly_budgets WHERE category_id = ? AND year_month = ?',
          [mappedCategoryId, row.year_month],
        );
        if (existingByCombo) {
          await transactionDb.run(
            `UPDATE monthly_budgets SET amount_paise = ?, updated_at = ? WHERE id = ?`,
            [row.amount_paise, row.updated_at, existingByCombo.id],
          );
        } else {
          await transactionDb.run(
            `INSERT INTO monthly_budgets (id, category_id, year_month, amount_paise, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               category_id = excluded.category_id,
               year_month = excluded.year_month,
               amount_paise = excluded.amount_paise,
               created_at = excluded.created_at,
               updated_at = excluded.updated_at`,
            [
              row.id,
              mappedCategoryId,
              row.year_month,
              row.amount_paise,
              row.created_at,
              row.updated_at,
            ],
          );
        }
      }

      for (const row of backup.data.recurring_transactions) {
        await transactionDb.run(
          `INSERT INTO recurring_transactions (
            id, type, amount_paise, category_id, account_id, payment_method, frequency,
            next_due_date, notes, is_active, last_notified_date, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            type = excluded.type,
            amount_paise = excluded.amount_paise,
            category_id = excluded.category_id,
            account_id = excluded.account_id,
            payment_method = excluded.payment_method,
            frequency = excluded.frequency,
            next_due_date = excluded.next_due_date,
            notes = excluded.notes,
            is_active = excluded.is_active,
            last_notified_date = excluded.last_notified_date,
            created_at = excluded.created_at,
            updated_at = excluded.updated_at`,
          [
            row.id,
            row.type,
            row.amount_paise,
            mapBackupCategoryId(row.category_id, categoryIdMap)!,
            mapBackupAccountId(row.account_id, accountIdMap)!,
            row.payment_method ?? null,
            row.frequency,
            row.next_due_date,
            row.notes ?? null,
            row.is_active ?? 1,
            row.last_notified_date ?? null,
            row.created_at,
            row.updated_at,
          ],
        );
      }

      for (const table of INVESTMENT_TABLES) {
        const columns = INVESTMENT_COLUMNS[table];
        const valuesPlaceholders = columns.map(() => '?').join(', ');
        const conflictSql =
          table === 'investment_modules'
            ? `ON CONFLICT(module) DO UPDATE SET created_at = excluded.created_at`
            : `ON CONFLICT(id) DO UPDATE SET ${columns
                .filter((column) => column !== 'id')
                .map((column) => `${column} = excluded.${column}`)
                .join(', ')}`;

        for (const row of backup.data[table] ?? []) {
          await transactionDb.run(
            `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${valuesPlaceholders}) ${conflictSql}`,
            columns.map((column) => {
              if (column === 'is_paused') return (row[column] ?? 0) as number;
              if (column === 'notifications_enabled' || column === 'reminder_enabled') {
                return (row[column] ?? 1) as number;
              }
              return (row[column] ?? null) as string | number | null;
            }),
          );
        }
      }

      const localAccountRows = await transactionDb.all<{
        id: string;
        type: string;
        is_archived: number;
      }>('SELECT id, type, is_archived FROM accounts');
      const validActiveNonCardAccountIds = new Set(
        localAccountRows
          .filter((a) => a.is_archived === 0 && a.type !== 'credit_card')
          .map((a) => a.id),
      );
      const validActiveCreditCardIds = new Set(
        localAccountRows
          .filter((a) => a.is_archived === 0 && a.type === 'credit_card')
          .map((a) => a.id),
      );
      const restoredKeys = new Set<string>();
      for (const row of backup.data.app_settings) {
        const key = row.key;
        if (
          isExcludedSmsDeviceSetting(key) ||
          isRuntimeNotificationSetting(key) ||
          isGoogleIntegrationRuntimeSetting(key)
        )
          continue;
        if (restoredKeys.has(key)) continue;
        restoredKeys.add(key);

        const settingValue =
          ACCOUNT_REFERENCE_SETTING_KEYS.has(key) && row.value
            ? (accountIdMap.get(row.value) ?? row.value)
            : row.value;

        if (isFinancialBudgetSettingKey(key)) {
          await transactionDb.run(
            `INSERT INTO app_settings (key, value) VALUES (?, ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
            [key, settingValue],
          );
          continue;
        }

        if (
          key === 'bank_account_onboarding_completed' ||
          key === 'credit_card_onboarding_completed'
        ) {
          if (settingValue !== '0' && settingValue !== '1') continue;
          if (settingValue === '1') {
            await transactionDb.run(
              `INSERT INTO app_settings (key, value) VALUES (?, '1')
               ON CONFLICT(key) DO UPDATE SET value = '1'`,
              [key],
            );
          } else {
            await transactionDb.run(
              'INSERT OR IGNORE INTO app_settings (key, value) VALUES (?, ?)',
              [key, '0'],
            );
          }
          continue;
        }

        if (PRESERVED_DEVICE_LOCAL_SETTING_KEYS.has(key)) {
          const existingLocalSetting = await transactionDb.get<{ value: string }>(
            'SELECT value FROM app_settings WHERE key = ?',
            [key],
          );
          const shouldBackfillDefaultAccount =
            (key === 'default_account_id' || key === 'default_credit_card_id') &&
            existingLocalSetting?.value === '' &&
            settingValue !== '';
          if (
            (!existingLocalSetting || shouldBackfillDefaultAccount) &&
            isValidBackfillDeviceSettingValue(
              key,
              settingValue,
              validActiveNonCardAccountIds,
              validActiveCreditCardIds,
            )
          ) {
            await transactionDb.run(
              `INSERT INTO app_settings (key, value) VALUES (?, ?)
               ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
              [key, settingValue],
            );
          }
          continue;
        }

        // Preserve any existing local settings for unrecognized device keys; backfill if absent.
        await transactionDb.run('INSERT OR IGNORE INTO app_settings (key, value) VALUES (?, ?)', [
          key,
          settingValue,
        ]);
      }

      // Reconcile pending_tx_sources:* and pending_tx_fingerprint:* metadata so restores never leave orphans.
      await transactionDb.run(
        `DELETE FROM app_settings
         WHERE key LIKE 'pending_tx_sources:%'
           AND NOT EXISTS (
             SELECT 1 FROM pending_transactions
             WHERE id = substr(app_settings.key, length('pending_tx_sources:') + 1)
               AND status = 'pending'
           )`,
      );
      await transactionDb.run(
        `DELETE FROM app_settings
         WHERE key LIKE 'pending_tx_fingerprint:%'
           AND NOT EXISTS (
             SELECT 1 FROM pending_transactions
             WHERE id = app_settings.value AND status = 'pending'
           )`,
      );

      if (preparedVault.shouldRestoreVault) {
        if (preparedVault.freshKeyMetadata) {
          await insertVaultKeyMetadata(transactionDb, preparedVault.freshKeyMetadata);
        }

        const localCats = await transactionDb.all<VaultCategoryRow>(
          'SELECT * FROM vault_categories',
        );
        const localCatById = new Map(localCats.map((cat) => [cat.id, cat]));
        const localCatByLowerName = new Map(
          localCats.map((cat) => [cat.name.trim().toLowerCase(), cat]),
        );
        const categoryIdMap = new Map<string, string>();

        for (const row of preparedVault.categories) {
          const lowerName = row.name.trim().toLowerCase();
          const existingById = localCatById.get(row.id);
          const existingByName = localCatByLowerName.get(lowerName);

          if (existingById) {
            if (existingByName && existingByName.id !== row.id) {
              // Rename conflict: map incoming items referencing row.id to the category holding that name locally,
              // leaving existingById intact so local references and UNIQUE(name) remain valid.
              categoryIdMap.set(row.id, existingByName.id);
            } else {
              const oldLower = existingById.name.trim().toLowerCase();
              await transactionDb.run(
                `UPDATE vault_categories SET name = ?, created_at = ?, updated_at = ? WHERE id = ?`,
                [row.name, row.created_at, row.updated_at, row.id],
              );
              if (oldLower !== lowerName) {
                localCatByLowerName.delete(oldLower);
              }
              const updatedCat = { ...row };
              localCatById.set(row.id, updatedCat);
              localCatByLowerName.set(lowerName, updatedCat);
              categoryIdMap.set(row.id, row.id);
            }
          } else if (existingByName) {
            categoryIdMap.set(row.id, existingByName.id);
          } else {
            await transactionDb.run(
              `INSERT INTO vault_categories (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)`,
              [row.id, row.name, row.created_at, row.updated_at],
            );
            const insertedCat = { ...row };
            localCatById.set(row.id, insertedCat);
            localCatByLowerName.set(lowerName, insertedCat);
            categoryIdMap.set(row.id, row.id);
          }
        }

        const fieldsByItemId = new Map<string, VaultItemDataRow[]>();
        for (const fieldRow of preparedVault.encryptedDataRows) {
          const list = fieldsByItemId.get(fieldRow.item_id) ?? [];
          list.push(fieldRow);
          fieldsByItemId.set(fieldRow.item_id, list);
        }

        for (const row of preparedVault.items) {
          const remappedCategoryId = row.category_id
            ? (categoryIdMap.get(row.category_id) ?? row.category_id)
            : null;
          await transactionDb.run(
            `INSERT INTO vault_items (
              id, type, title, category_id, is_archived, is_deleted, deleted_at, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
              type = excluded.type,
              title = excluded.title,
              category_id = excluded.category_id,
              is_archived = excluded.is_archived,
              is_deleted = excluded.is_deleted,
              deleted_at = excluded.deleted_at,
              created_at = excluded.created_at,
              updated_at = excluded.updated_at`,
            [
              row.id,
              row.type,
              row.title,
              remappedCategoryId,
              row.is_archived,
              row.is_deleted,
              row.deleted_at,
              row.created_at,
              row.updated_at,
            ],
          );

          const incomingFields = fieldsByItemId.get(row.id) ?? [];
          for (const fieldRow of incomingFields) {
            await transactionDb.run(
              `INSERT INTO vault_item_data (
                id, item_id, field_key, ciphertext, iv, auth_tag, key_version, algorithm, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(item_id, field_key) DO UPDATE SET
                ciphertext = excluded.ciphertext,
                iv = excluded.iv,
                auth_tag = excluded.auth_tag,
                key_version = excluded.key_version,
                algorithm = excluded.algorithm,
                created_at = excluded.created_at,
                updated_at = excluded.updated_at`,
              [
                fieldRow.id,
                fieldRow.item_id,
                fieldRow.field_key,
                fieldRow.ciphertext,
                fieldRow.iv,
                fieldRow.auth_tag,
                fieldRow.key_version,
                fieldRow.algorithm,
                fieldRow.created_at,
                fieldRow.updated_at,
              ],
            );
          }

          if (incomingFields.length === 0) {
            await transactionDb.run('DELETE FROM vault_item_data WHERE item_id = ?', [row.id]);
          } else {
            const placeholders = incomingFields.map(() => '?').join(', ');
            await transactionDb.run(
              `DELETE FROM vault_item_data WHERE item_id = ? AND field_key NOT IN (${placeholders})`,
              [row.id, ...incomingFields.map((f) => f.field_key)],
            );
          }
        }

        for (const row of preparedVault.settings) {
          await transactionDb.run(
            `INSERT INTO vault_settings (key, value, created_at, updated_at) VALUES (?, ?, ?, ?)
             ON CONFLICT(key) DO UPDATE SET
               value = excluded.value,
               created_at = excluded.created_at,
               updated_at = excluded.updated_at`,
            [row.key, row.value, row.created_at, row.updated_at],
          );
        }

        const vCatCount = await transactionDb.get<{ count: number }>(
          'SELECT COUNT(*) as count FROM vault_categories',
        );
        if (!vCatCount || vCatCount.count === 0) {
          await seedVaultCategoriesIfEmpty(transactionDb);
        }
      }

      const fkViolations = await transactionDb.all<{ table: string }>('PRAGMA foreign_key_check');
      if (fkViolations.length > 0) {
        throw new ValidationError('Backup restore failed foreign-key integrity verification');
      }
    });
  } catch (cause) {
    if (replaceMode || preparedVault.freshKeyMetadata) {
      try {
        await lockVaultCrypto();
      } catch {
        // Ignore cleanup error
      }
      resetVaultSessionState('auth_required');
    }
    throw cause;
  }

  const cleanupErrors: unknown[] = [];
  clearDecryptedVaultCache();
  if (replaceMode) {
    try {
      await lockVaultCrypto();
    } catch (cleanupErr) {
      cleanupErrors.push(cleanupErr);
    } finally {
      resetVaultSessionState('auth_required');
    }
  } else if (preparedVault.freshKeyMetadata) {
    resetVaultSessionState('unlocked');
  }
  invalidateInvestmentPendingSync(db);

  if (replaceMode) {
    try {
      await clearVaultDerivedNotifications();
    } catch (cleanupErr) {
      cleanupErrors.push(cleanupErr);
    }
  }

  try {
    const postRestoreSettings = await getAppSettings(db);
    if (
      postRestoreSettings.bankAccountOnboardingCompleted &&
      postRestoreSettings.creditCardOnboardingCompleted
    ) {
      await repairAccountAndCreditCardDefaults(db, { createMissingFallbacks: true });
    } else {
      await repairAccountAndCreditCardDefaults(db, { createMissingFallbacks: false });
    }
    refreshWidgetAfterCommit();
  } catch (cleanupErr) {
    cleanupErrors.push(cleanupErr);
  }
  try {
    await notifyDataChanged();
    await notifyDataChanged('vault');
  } catch (cleanupErr) {
    cleanupErrors.push(cleanupErr);
  }

  if (cleanupErrors.length > 0) {
    const firstError = cleanupErrors[0];
    const message =
      firstError instanceof Error ? firstError.message : 'Post-restore cleanup failed';
    throw new PostCommitCleanupError(
      `Restore committed to database, but post-commit cleanup failed: ${message}`,
      firstError,
    );
  }
}

export class PostCommitCleanupError extends Error {
  readonly committed = true;
  readonly originalError: unknown;

  constructor(message: string, originalError: unknown) {
    super(message);
    this.name = 'PostCommitCleanupError';
    this.originalError = originalError;
  }
}

let inFlightRecoveryRestorePromise: Promise<void> | null = null;

export function isRecoveryRestoreInProgress(): boolean {
  return inFlightRecoveryRestorePromise !== null;
}

export function hasPortableVaultItems(backup: BackupPayload): boolean {
  return backup.version === BACKUP_VERSION && Array.isArray(backup.data.vault_items_portable);
}

/**
 * Explicitly resets an unrecoverable destination Vault and restores the validated portable
 * backup onto a fresh Keystore KEK/DEK. Full backup schema & field validation run before any
 * destructive reset; finance tables remain untouched until the final atomic SQLite commit.
 */
export async function restorePortableBackupWithVaultReset(
  db: DbClient,
  backup: BackupPayload,
  options: { confirmed: boolean },
): Promise<void> {
  if (!options?.confirmed) {
    throw new ValidationError(
      'Explicit confirmation is required before replacing an unrecoverable Vault.',
    );
  }
  if (inFlightRecoveryRestorePromise || isVaultResetInProgress()) {
    throw new ValidationError('Vault recovery restore is already in progress.');
  }

  // Validate complete backup structure, categories, settings, portable items, and fields
  // before any destructive Vault reset runs.
  validateBackupPayload(backup);
  if (!hasPortableVaultItems(backup)) {
    throw new ValidationError(
      'Selected backup does not contain portable Vault data. Existing Vault data was preserved.',
    );
  }
  if (isVaultExplicitlyLocked()) {
    throw new ValidationError('Vault is locked. Unlock your Vault before restoring Vault data.');
  }

  inFlightRecoveryRestorePromise = (async () => {
    await resetVaultExplicitly(db, { confirmed: true });
    await restoreBackup(db, backup);
  })().finally(() => {
    inFlightRecoveryRestorePromise = null;
  });

  return inFlightRecoveryRestorePromise;
}
