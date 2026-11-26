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
  validateVaultSettingKey,
  type VaultCategoryRow,
  type VaultItemDataRow,
  type VaultItemRow,
  type VaultItemType,
  type VaultKeyMetadata,
  type VaultKeyMetadataRow,
  type VaultSettingRow,
} from '../../core/vault';
import { createId } from '../../shared/utils/ids';

export const BACKUP_FORMAT = 'khisafe-backup';
export const LEGACY_BACKUP_FORMAT = 'khisafe-backup';
export const BACKUP_VERSION_V1 = 1;
export const BACKUP_VERSION = 2;

export type PortableVaultItem = {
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
    vault_items_portable?: PortableVaultItem[];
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
    throw new ValidationError('Vault is locked. Unlock your Vault before creating a backup.');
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
      throw new Error(
        `Vault could not be unlocked for backup: ${
          cause instanceof Error ? cause.message : 'unlock failed'
        }`,
      );
    }
    if (!unlocked) {
      throw new Error('Vault could not be unlocked. Unlock your Vault before creating a backup.');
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
  delete settings.sms_detection_enabled;
  delete settings.sms_auto_add_transactions_enabled;
  for (const key of Object.keys(settings)) {
    if (key.startsWith('sms_auto_added_fingerprint:')) delete settings[key];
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

function validatePortableVaultItemsPayload(
  items: unknown,
  categoryIds: Set<string> | null,
): void {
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
    if (item.deleted_at !== null && item.deleted_at !== undefined && typeof item.deleted_at !== 'string') {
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
    for (const [fieldKey, fieldValue] of Object.entries(item.fields)) {
      validateVaultFieldKey(fieldKey);
      if (typeof fieldValue !== 'string') {
        throw new ValidationError(`Backup Vault field "${fieldKey}" must have a string value`);
      }
    }
  }
}

function validateBackupPayload(backup: BackupPayload): BackupPayload {
  if (!backup || typeof backup !== 'object') {
    throw new ValidationError('Backup file is empty or invalid');
  }
  if (backup.format !== BACKUP_FORMAT) {
    throw new ValidationError('This file is not a Khisafe backup');
  }
  if (backup.version !== BACKUP_VERSION_V1 && backup.version !== BACKUP_VERSION) {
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

  if (backup.version === BACKUP_VERSION) {
    if (
      backup.data.vault_key_metadata !== undefined ||
      backup.data.vault_item_data !== undefined ||
      backup.data.vault_items !== undefined
    ) {
      throw new ValidationError(
        'V2 backup must not contain device-bound Vault key metadata or raw ciphertext records',
      );
    }
    const categoryIds = validateVaultCategoriesPayload(backup.data.vault_categories);
    if (backup.data.vault_settings !== undefined) {
      validateVaultSettingsPayload(backup.data.vault_settings);
    }
    validatePortableVaultItemsPayload(backup.data.vault_items_portable, categoryIds);
  } else {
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

function mapVaultKeyRowToMetadata(row: VaultKeyMetadataRow): VaultKeyMetadata {
  return {
    version: row.version,
    wrappedDek: row.wrapped_dek,
    wrappingAlgorithm: row.wrapping_algorithm,
    wrappingIv: row.wrapping_iv,
    wrappingTag: row.wrapping_tag,
    createdAt: row.created_at,
    status: row.status as VaultKeyMetadata['status'],
  };
}

async function recoverV1PortableVaultItems(
  backup: BackupPayload,
  destActiveKey: VaultKeyMetadata | null,
  wasDestUnlocked: boolean,
): Promise<PortableVaultItem[] | null> {
  const v1Items = backup.data.vault_items ?? [];
  const v1Data = backup.data.vault_item_data ?? [];
  if (v1Items.length === 0 && v1Data.length === 0) {
    return null;
  }

  const v1ActiveKeyRow = [...(backup.data.vault_key_metadata ?? [])]
    .filter((row) => row.status === 'active')
    .sort((a, b) => b.version - a.version)[0];

  if (v1Data.length > 0 && !v1ActiveKeyRow) {
    throw new ValidationError(
      'This V1 backup contains device-bound encrypted Vault data without key metadata and cannot be restored.',
    );
  }

  const restoreDestinationAfterSourceMutation = async (): Promise<boolean> => {
    if (destActiveKey) {
      try {
        const reloaded = await unlockVaultCrypto(destActiveKey);
        if (reloaded) {
          resetVaultSessionState('unlocked');
          return true;
        }
      } catch {
        // Fall through to fail closed so source DEK is never left active
      }
    }
    try {
      await lockVaultCrypto();
    } catch {
      // Ignore cleanup error
    }
    resetVaultSessionState('auth_required');
    return false;
  };

  if (v1ActiveKeyRow) {
    let unwrapped = false;
    try {
      unwrapped = await unlockVaultCrypto(mapVaultKeyRowToMetadata(v1ActiveKeyRow));
    } catch {
      // Unwrap failures throw before VaultKeyManager replaces activeDek.
      // Preserve an already-unlocked destination session; only fail closed if activeDek was lost.
      if (wasDestUnlocked && !(await isVaultUnlocked())) {
        await restoreDestinationAfterSourceMutation();
      }
      throw new ValidationError(
        'This V1 backup contains device-bound Vault data whose original encryption key is unavailable on this installation. Export a V2 backup from the original device to migrate Vault data.',
      );
    }
    if (!unwrapped) {
      if (wasDestUnlocked && !(await isVaultUnlocked())) {
        await restoreDestinationAfterSourceMutation();
      }
      throw new ValidationError(
        'This V1 backup contains device-bound Vault data whose original encryption key could not be unlocked on this installation.',
      );
    }
  }

  const fieldsByItem = new Map<string, Record<string, string>>();
  try {
    for (const row of v1Data) {
      const plaintext = await decryptVaultField(row.item_id, row.field_key, {
        ciphertext: row.ciphertext,
        iv: row.iv,
        authTag: row.auth_tag,
        keyVersion: row.key_version,
        algorithm: row.algorithm,
      });
      const existing = fieldsByItem.get(row.item_id) ?? {};
      existing[row.field_key] = plaintext;
      fieldsByItem.set(row.item_id, existing);
    }
  } catch {
    if (v1ActiveKeyRow) {
      await restoreDestinationAfterSourceMutation();
    }
    throw new ValidationError(
      'This V1 backup contains device-bound Vault data that could not be decrypted on this installation. Export a V2 backup from the original device to migrate Vault data.',
    );
  }

  if (v1ActiveKeyRow) {
    if (destActiveKey) {
      const restored = await restoreDestinationAfterSourceMutation();
      if (!restored) {
        throw new Error(
          'Vault recovery required: existing destination Vault key could not be reloaded. Existing Vault data and key metadata were preserved.',
        );
      }
    } else {
      try {
        await lockVaultCrypto();
      } catch {
        // Ignore cleanup error
      }
      resetVaultSessionState('auth_required');
    }
  }

  return v1Items.map((item) => ({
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

async function prepareVaultRestore(
  db: DbClient,
  backup: BackupPayload,
): Promise<PreparedVaultRestore> {
  const hasVaultPayload =
    backup.version === BACKUP_VERSION ||
    (backup.data.vault_items?.length ?? 0) > 0 ||
    (backup.data.vault_item_data?.length ?? 0) > 0;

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
    allKeyMeta
      .filter((key) => key.status === 'active')
      .sort((a, b) => b.version - a.version)[0] ?? null;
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
    throw new ValidationError('Vault is locked. Unlock your Vault before restoring Vault data.');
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

  const portableItems =
    backup.version === BACKUP_VERSION
      ? (backup.data.vault_items_portable ?? [])
      : await recoverV1PortableVaultItems(backup, activeKeyMeta, wasDestUnlocked);

  if (portableItems === null) {
    return {
      shouldRestoreVault: false,
      categories: [],
      items: [],
      encryptedDataRows: [],
      settings: [],
      freshKeyMetadata: null,
    };
  }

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

export async function restoreBackup(db: DbClient, backup: BackupPayload): Promise<void> {
  validateBackupPayload(backup);
  const preparedVault = await prepareVaultRestore(db, backup);

  try {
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

      if (preparedVault.shouldRestoreVault) {
        await transactionDb.run('DELETE FROM vault_item_data');
        await transactionDb.run('DELETE FROM vault_items');
        await transactionDb.run('DELETE FROM vault_categories');
        await transactionDb.run('DELETE FROM vault_settings');

        if (preparedVault.freshKeyMetadata) {
          await insertVaultKeyMetadata(transactionDb, preparedVault.freshKeyMetadata);
        }

        for (const row of preparedVault.categories) {
          await transactionDb.run(
            `INSERT INTO vault_categories (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)`,
            [row.id, row.name, row.created_at, row.updated_at],
          );
        }
        for (const row of preparedVault.items) {
          await transactionDb.run(
            `INSERT INTO vault_items (
              id, type, title, category_id, is_archived, is_deleted, deleted_at, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              row.id,
              row.type,
              row.title,
              row.category_id,
              row.is_archived,
              row.is_deleted,
              row.deleted_at,
              row.created_at,
              row.updated_at,
            ],
          );
        }
        for (const row of preparedVault.encryptedDataRows) {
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
        for (const row of preparedVault.settings) {
          await transactionDb.run(
            `INSERT INTO vault_settings (key, value, created_at, updated_at) VALUES (?, ?, ?, ?)`,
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
    });
  } catch (cause) {
    if (preparedVault.freshKeyMetadata) {
      try {
        await lockVaultCrypto();
      } catch {
        // Ignore cleanup error
      }
      resetVaultSessionState('auth_required');
    }
    throw cause;
  }

  clearDecryptedVaultCache();
  if (preparedVault.freshKeyMetadata) {
    resetVaultSessionState('unlocked');
  }

  const cleanupErrors: unknown[] = [];
  try {
    await clearDeferredSmsQueue();
  } catch (cleanupErr) {
    cleanupErrors.push(cleanupErr);
  }
  try {
    await db.withExclusiveTransaction((transactionDb) =>
      transactionDb.run("DELETE FROM pending_sms_transactions WHERE status = 'pending'"),
    );
  } catch (cleanupErr) {
    cleanupErrors.push(cleanupErr);
  }
  try {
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
  return (
    backup.version === BACKUP_VERSION && Array.isArray(backup.data.vault_items_portable)
  );
}

export function hasLegacyDeviceBoundVaultItems(backup: BackupPayload): boolean {
  return (
    backup.version !== BACKUP_VERSION &&
    ((backup.data.vault_items?.length ?? 0) > 0 ||
      (backup.data.vault_item_data?.length ?? 0) > 0 ||
      (backup.data.vault_key_metadata?.length ?? 0) > 0)
  );
}

/**
 * Explicitly resets an unrecoverable destination Vault and restores the validated portable V2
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
      'Selected backup does not contain portable V2 Vault data. Existing Vault data was preserved.',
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
