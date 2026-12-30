import {
  validateVaultCategoryName,
  validateVaultFieldKey,
  validateVaultItemInput,
  validateVaultReminderFields,
  validateVaultSettingKey,
  type VaultCategoryRow,
  type VaultSettingRow,
} from '../../core/vault';
import { ValidationError } from '../../shared/utils/validation';
import type { PortableVaultItem } from './backupTypes';

export const VALID_ACCOUNT_TYPES = new Set(['cash', 'bank', 'credit_card']);
export const VALID_CATEGORY_KINDS = new Set(['income', 'expense']);
export const VALID_LOAN_DIRECTIONS = new Set(['lent', 'borrowed']);
export const VALID_TRANSACTION_TYPES = new Set([
  'income',
  'expense',
  'transfer',
  'loan_given',
  'loan_received',
  'loan_repayment',
  'credit_card_payment',
  'refund',
]);
export const VALID_PENDING_TRANSACTION_TYPES = new Set([
  'income',
  'expense',
  'refund',
  'transfer',
  'credit_card_payment',
]);
export const VALID_PAYMENT_METHODS = new Set([
  'cash',
  'upi',
  'debit_card',
  'credit_card',
  'bank_transfer',
  'other',
]);
export const VALID_RECURRING_FREQUENCIES = new Set(['daily', 'weekly', 'monthly', 'yearly']);
export const VALID_FD_PAYOUT_TYPES = new Set(['cumulative', 'monthly', 'quarterly', 'half_yearly']);
export const VALID_COMPOUNDING_FREQUENCIES = new Set([
  'monthly',
  'quarterly',
  'half_yearly',
  'yearly',
]);
export const VALID_RD_FREQUENCIES = new Set([
  'daily',
  'weekly',
  'monthly',
  'quarterly',
  'half_yearly',
  'yearly',
]);
export const VALID_INVESTMENT_MODULES = new Set(['fd', 'rd', 'mf']);
export const VALID_MF_CATEGORIES = new Set([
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
export const VALID_MF_TYPES = new Set(['lumpsum', 'sip']);
export const VALID_MF_STATUSES = new Set(['active', 'paused', 'completed', 'closed']);
export const VALID_MF_TX_TYPES = new Set(['lumpsum', 'sip', 'manual']);
export const VALID_MF_PENDING_STATUSES = new Set(['pending', 'accepted', 'deleted', 'skipped']);
export const VALID_INVESTMENT_ACTIONS = new Set([
  'created',
  'instalment',
  'closed',
  'valuation',
  'investment',
]);

export function validateVaultCategoriesPayload(categories: unknown): Set<string> {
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

export function validateVaultSettingsPayload(settings: unknown): void {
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

export function validatePortableVaultItemsPayload(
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
