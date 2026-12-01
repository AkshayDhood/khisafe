import type { EncryptedPayload, VaultItemInput, VaultItemType } from '../types';
import { isLocalDateString } from '../../../shared/utils/dates';

export class VaultValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VaultValidationError';
  }
}

const ALLOWED_ITEM_TYPES: Set<VaultItemType> = new Set([
  'NOTE',
  'PASSWORD',
  'BIRTHDAY',
  'REMINDER',
]);

function validateVaultItemType(type: string): VaultItemType {
  const normalized = type?.toUpperCase() as VaultItemType;
  if (!ALLOWED_ITEM_TYPES.has(normalized)) {
    throw new VaultValidationError(
      `Invalid Vault item type "${type}". Allowed types are: NOTE, PASSWORD, BIRTHDAY, REMINDER`,
    );
  }
  return normalized;
}

export function validateVaultItemInput(input: Partial<VaultItemInput>): void {
  if (!input.type) {
    throw new VaultValidationError('Vault item type is required');
  }
  validateVaultItemType(input.type);

  if (!input.title || typeof input.title !== 'string' || !input.title.trim()) {
    throw new VaultValidationError('Vault item title is required and cannot be blank');
  }

  if (input.title.length > 255) {
    throw new VaultValidationError('Vault item title cannot exceed 255 characters');
  }
}

export function validateBirthdayReminderDays(days: number): number {
  if (!Number.isInteger(days) || days < 1 || days > 30) {
    throw new VaultValidationError(
      'Birthday reminder days before must be an integer between 1 and 30 days',
    );
  }
  return days;
}

export function validateVaultReminderFields(fields: Record<string, string>): void {
  if (!fields.reminder_title?.trim()) {
    throw new VaultValidationError('Reminder title is required');
  }
  if (!isLocalDateString(fields.reminder_date ?? '')) {
    throw new VaultValidationError('Reminder date is invalid');
  }
  if (!/^([01]\d|2[0-3]):([0-5]\d)$/.test(fields.reminder_time ?? '')) {
    throw new VaultValidationError('Reminder time is invalid');
  }

  for (const key of ['notification_enabled', 'advance_notification_enabled']) {
    const value = fields[key];
    if (value !== undefined && value !== '0' && value !== '1') {
      throw new VaultValidationError(`Reminder setting "${key}" is invalid`);
    }
  }

  const advanceDays = fields.advance_days;
  if (
    (advanceDays !== undefined &&
      (!/^\d+$/.test(advanceDays) ||
        Number(advanceDays) < 1 ||
        Number(advanceDays) > 30)) ||
    (fields.advance_notification_enabled === '1' && advanceDays === undefined)
  ) {
    throw new VaultValidationError('Advance reminder days must be between 1 and 30');
  }

  const completedAt = fields.completed_at;
  if (completedAt && !isValidCompletionTimestamp(completedAt)) {
    throw new VaultValidationError('Reminder completion timestamp is invalid');
  }
}

function isValidCompletionTimestamp(value: string): boolean {
  const match =
    /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.\d{1,3})?(?:Z|[+-](?:0\d|1\d|2[0-3]):[0-5]\d)$/.exec(
      value,
    );
  return Boolean(match && isLocalDateString(match[1]!) && Number.isFinite(Date.parse(value)));
}

export function validateVaultCategoryName(name: string): string {
  if (!name || typeof name !== 'string' || !name.trim()) {
    throw new VaultValidationError('Vault category name cannot be empty');
  }
  const trimmed = name.trim();
  if (trimmed.length > 100) {
    throw new VaultValidationError('Vault category name cannot exceed 100 characters');
  }
  return trimmed;
}

export function validateVaultFieldKey(key: string): string {
  if (!key || typeof key !== 'string' || !key.trim()) {
    throw new VaultValidationError('Vault field key cannot be empty');
  }
  const trimmed = key.trim();
  if (!/^[a-zA-Z0-9_\-\.]+$/.test(trimmed)) {
    throw new VaultValidationError(
      `Invalid Vault field key "${key}". Field keys may only contain letters, numbers, underscores, dashes, and periods.`,
    );
  }
  return trimmed;
}

export function validateVaultSettingKey(key: string): string {
  if (!key || typeof key !== 'string' || !key.trim()) {
    throw new VaultValidationError('Vault setting key cannot be empty');
  }
  return key.trim();
}

export function validateEncryptedPayload(payload: EncryptedPayload): void {
  if (typeof payload.ciphertext !== 'string') {
    throw new VaultValidationError('Ciphertext payload is required and must be a valid string');
  }
  if (!payload.iv || typeof payload.iv !== 'string') {
    throw new VaultValidationError('Encryption IV is required and must be a valid string');
  }
  if (!payload.authTag || typeof payload.authTag !== 'string') {
    throw new VaultValidationError('Authentication tag is required and must be a valid string');
  }
  if (typeof payload.keyVersion !== 'number' || payload.keyVersion < 1) {
    throw new VaultValidationError('Key version must be a positive integer');
  }
}
