import { nowIso } from '../../../shared/utils/dates';
import { createId } from '../../../shared/utils/ids';
import { ValidationError } from '../../../shared/utils/validation';
import type { Account, AccountType } from '../../../shared/types/domain';
import { PREDEFINED_INDIAN_BANKS } from '../../../shared/constants/indianBanks';
import { assertPaise } from '../../../shared/utils/money';
import type { DbClient } from '../connection/adapter';
import { mapAccount, type AccountRow } from '../mappers';
import { notifyDataChanged } from '../initialization/notify';

export function normalizeInstitutionCode(value?: string | null): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed.toUpperCase() : null;
}

export function deriveCustomInstitutionCode(institutionName: string): string {
  const trimmed = institutionName.trim();
  const lower = trimmed.toLowerCase();
  const predefined = PREDEFINED_INDIAN_BANKS.find(
    (bank) =>
      bank.institutionName.toLowerCase() === lower || bank.shortName.toLowerCase() === lower,
  );
  if (predefined) {
    return predefined.institutionCode;
  }
  const normalized = trimmed
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!normalized) {
    throw new ValidationError('Enter a valid bank or institution name');
  }
  return normalized;
}

async function assertNoActiveDuplicateInstitution(
  db: DbClient,
  institutionCode: string | null,
  excludeAccountId?: string,
): Promise<void> {
  if (!institutionCode) return;
  const existing = excludeAccountId
    ? await db.get<{ id: string; name: string }>(
        `SELECT id, name FROM accounts
         WHERE is_archived = 0 AND UPPER(TRIM(institution_code)) = ? AND id <> ?
         LIMIT 1`,
        [institutionCode, excludeAccountId],
      )
    : await db.get<{ id: string; name: string }>(
        `SELECT id, name FROM accounts
         WHERE is_archived = 0 AND UPPER(TRIM(institution_code)) = ?
         LIMIT 1`,
        [institutionCode],
      );
  if (existing) {
    throw new ValidationError(
      `An active account for ${existing.name} (${institutionCode}) already exists`,
    );
  }
}

export function normalizeInstitutionName(value?: string | null): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

export function validateLastFourDigits(value?: string | null): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  if (!/^\d{4}$/.test(trimmed)) {
    throw new ValidationError('Last four digits must be exactly 4 numeric digits');
  }
  return trimmed;
}

export async function listAccounts(db: DbClient, includeArchived = true): Promise<Account[]> {
  const sql = includeArchived
    ? 'SELECT * FROM accounts ORDER BY is_archived ASC, name COLLATE NOCASE ASC'
    : 'SELECT * FROM accounts WHERE is_archived = 0 ORDER BY name COLLATE NOCASE ASC';
  const rows = await db.all<AccountRow>(sql);
  return rows.map(mapAccount);
}

export async function getAccount(db: DbClient, id: string): Promise<Account | undefined> {
  const row = await db.get<AccountRow>('SELECT * FROM accounts WHERE id = ?', [id]);
  return row ? mapAccount(row) : undefined;
}

export async function createAccount(
  db: DbClient,
  input: {
    name: string;
    type: AccountType;
    openingBalancePaise: number;
    creditLimitPaise?: number | null;
    institutionCode?: string | null;
    institutionName?: string | null;
    lastFourDigits?: string | null;
  },
  options: { notify?: boolean } = {},
): Promise<Account> {
  if (!input.name.trim()) {
    throw new ValidationError('Account name is required');
  }
  assertPaise(input.openingBalancePaise);
  if (
    input.type === 'credit_card' &&
    input.creditLimitPaise != null &&
    (!Number.isSafeInteger(input.creditLimitPaise) || input.creditLimitPaise < 0)
  ) {
    throw new ValidationError('Credit limit cannot be negative');
  }
  const institutionCode = normalizeInstitutionCode(input.institutionCode);
  const institutionName = normalizeInstitutionName(input.institutionName);
  const lastFourDigits = validateLastFourDigits(input.lastFourDigits);
  await assertNoActiveDuplicateInstitution(db, institutionCode);
  const timestamp = nowIso();
  const account: Account = {
    id: createId(),
    name: input.name.trim(),
    type: input.type,
    openingBalancePaise: input.openingBalancePaise,
    creditLimitPaise: input.type === 'credit_card' ? (input.creditLimitPaise ?? null) : null,
    isArchived: false,
    institutionCode,
    institutionName,
    lastFourDigits,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  await db.run(
    `INSERT INTO accounts (
       id, name, type, opening_balance_paise, credit_limit_paise, is_archived,
       institution_code, institution_name, last_four_digits, created_at, updated_at
     )
     VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
    [
      account.id,
      account.name,
      account.type,
      account.openingBalancePaise,
      account.creditLimitPaise,
      account.institutionCode,
      account.institutionName,
      account.lastFourDigits,
      timestamp,
      timestamp,
    ],
  );
  if (options.notify !== false) {
    await notifyDataChanged('accounts');
  }
  return account;
}

export async function updateAccount(
  db: DbClient,
  id: string,
  input: {
    name: string;
    openingBalancePaise: number;
    creditLimitPaise?: number | null;
    institutionCode?: string | null;
    institutionName?: string | null;
    lastFourDigits?: string | null;
  },
): Promise<void> {
  if (!input.name.trim()) {
    throw new ValidationError('Account name is required');
  }
  assertPaise(input.openingBalancePaise);
  if (
    input.creditLimitPaise != null &&
    (!Number.isSafeInteger(input.creditLimitPaise) || input.creditLimitPaise < 0)
  ) {
    throw new ValidationError('Credit limit must be a non-negative paise amount');
  }
  const existing = await db.get<AccountRow>('SELECT * FROM accounts WHERE id = ?', [id]);
  const institutionCode =
    input.institutionCode !== undefined
      ? normalizeInstitutionCode(input.institutionCode)
      : (existing?.institution_code ?? null);
  const institutionName =
    input.institutionName !== undefined
      ? normalizeInstitutionName(input.institutionName)
      : (existing?.institution_name ?? null);
  const lastFourDigits =
    input.lastFourDigits !== undefined
      ? validateLastFourDigits(input.lastFourDigits)
      : (existing?.last_four_digits ?? null);
  if (existing && existing.is_archived === 0) {
    await assertNoActiveDuplicateInstitution(db, normalizeInstitutionCode(institutionCode), id);
  }
  await db.run(
    `UPDATE accounts
     SET name = ?, opening_balance_paise = ?, credit_limit_paise = ?,
         institution_code = ?, institution_name = ?, last_four_digits = ?, updated_at = ?
     WHERE id = ?`,
    [
      input.name.trim(),
      input.openingBalancePaise,
      input.creditLimitPaise ?? null,
      institutionCode,
      institutionName,
      lastFourDigits,
      nowIso(),
      id,
    ],
  );
  await notifyDataChanged('accounts');
}

export async function archiveAccount(db: DbClient, id: string, archived: boolean): Promise<void> {
  const existing = await db.get<{
    id: string;
    type: AccountType;
    is_archived: number;
    institution_code: string | null;
  }>('SELECT id, type, is_archived, institution_code FROM accounts WHERE id = ?', [id]);

  if (!archived) {
    await assertNoActiveDuplicateInstitution(
      db,
      normalizeInstitutionCode(existing?.institution_code),
      id,
    );
  }

  let replacementBankId: string | null = null;
  if (archived && existing && existing.type === 'bank' && existing.is_archived === 0) {
    const otherActiveBanks = await db.all<{ id: string }>(
      `SELECT id FROM accounts
       WHERE type = 'bank' AND is_archived = 0 AND id <> ?
       ORDER BY name COLLATE NOCASE ASC, id ASC`,
      [id],
    );
    if (otherActiveBanks.length === 0) {
      throw new ValidationError(
        'Keep at least one active bank account. Add another bank account before archiving this one.',
      );
    }
    replacementBankId = otherActiveBanks[0]!.id;
  }

  await db.run('UPDATE accounts SET is_archived = ?, updated_at = ? WHERE id = ?', [
    archived ? 1 : 0,
    nowIso(),
    id,
  ]);
  if (archived) {
    const defaultAccountRow = await db.get<{ value: string }>(
      "SELECT value FROM app_settings WHERE key = 'default_account_id'",
    );
    if (defaultAccountRow?.value === id) {
      if (existing?.type === 'bank' && replacementBankId) {
        await db.run("UPDATE app_settings SET value = ? WHERE key = 'default_account_id'", [
          replacementBankId,
        ]);
      } else {
        await db.run("UPDATE app_settings SET value = '' WHERE key = 'default_account_id'");
      }
      await notifyDataChanged('settings');
    }
  }
  await notifyDataChanged('accounts');
}
