import { nowIso } from '../../../shared/utils/dates';
import { createId } from '../../../shared/utils/ids';
import {
  isAccountCompatibleWithPaymentMethod,
  ValidationError,
} from '../../../shared/utils/validation';
import type { Account, AccountType, PaymentMethod } from '../../../shared/types/domain';
import { PREDEFINED_INDIAN_BANKS } from '../../../shared/constants/indianBanks';
import { assertPaise } from '../../../shared/utils/money';
import type { DbClient } from '../connection/adapter';
import { mapAccount, type AccountRow } from '../mappers';
import { notifyDataChanged } from '../initialization/notify';
import { refreshWidgetAfterCommit } from './widgetRefresh';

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

  if (
    archived &&
    existing?.type === 'cash' &&
    existing.is_archived === 0 &&
    !(await db.get<{ id: string }>(
      'SELECT id FROM accounts WHERE type = ? AND is_archived = 0 AND id <> ? LIMIT 1',
      ['cash', id],
    ))
  ) {
    throw new ValidationError('Keep at least one active Cash account');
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
      const preferredType = existing?.type === 'cash' ? 'cash' : existing?.type;
      const replacement = preferredType
        ? await db.get<{ id: string }>(
            `SELECT id FROM accounts
             WHERE type = ? AND is_archived = 0 AND id <> ?
             ORDER BY created_at ASC, id ASC LIMIT 1`,
            [preferredType, id],
          )
        : undefined;
      const cash = await db.get<{ id: string }>(
        `SELECT id FROM accounts
         WHERE type = 'cash' AND is_archived = 0 AND id <> ?
         ORDER BY created_at ASC, id ASC LIMIT 1`,
        [id],
      );
      await db.run("UPDATE app_settings SET value = ? WHERE key = 'default_account_id'", [
        replacement?.id ?? cash?.id ?? '',
      ]);
      await notifyDataChanged('settings');
    }
  }
  await notifyDataChanged('accounts');
}

export type AccountDeletionFallback = {
  account: Account;
  isCashFallback: boolean;
};

async function resolveAccountDeletionFallback(
  db: DbClient,
  target: Account,
): Promise<AccountDeletionFallback> {
  if (target.type === 'cash') {
    throw new ValidationError('Cash accounts cannot be deleted');
  }
  const settings = await db.get<{ value: string }>(
    "SELECT value FROM app_settings WHERE key = 'default_account_id'",
  );
  const sameTypeRows = await db.all<AccountRow>(
    `SELECT * FROM accounts
     WHERE type = ? AND is_archived = 0 AND id <> ?
     ORDER BY created_at ASC, id ASC`,
    [target.type, target.id],
  );
  const preferred = sameTypeRows.find((row) => row.id === settings?.value);
  const sameType = preferred ?? sameTypeRows[0];
  if (sameType) {
    return { account: mapAccount(sameType), isCashFallback: false };
  }
  const preferredCashRows = await db.all<AccountRow>(
    `SELECT * FROM accounts
     WHERE type = 'cash' AND is_archived = 0
     ORDER BY created_at ASC, id ASC`,
  );
  const preferredCash =
    preferredCashRows.find((row) => row.id === settings?.value) ?? preferredCashRows[0];
  if (!preferredCash) {
    throw new ValidationError('Keep an active Cash account before deleting this account');
  }
  return { account: mapAccount(preferredCash), isCashFallback: true };
}

export async function getAccountDeletionFallback(
  db: DbClient,
  id: string,
): Promise<AccountDeletionFallback> {
  const target = await getAccount(db, id);
  if (!target) throw new ValidationError('Account not found');
  return resolveAccountDeletionFallback(db, target);
}

const STORED_ACCOUNT_SETTINGS: {
  key: string;
  paymentMethod?: PaymentMethod;
}[] = [
  { key: 'default_account_id' },
  { key: 'default_expense_account_id' },
  { key: 'default_income_account_id' },
  { key: 'last_used_account_cash', paymentMethod: 'cash' },
  { key: 'last_used_account_upi', paymentMethod: 'upi' },
  { key: 'last_used_account_debit_card', paymentMethod: 'debit_card' },
  { key: 'last_used_account_credit_card', paymentMethod: 'credit_card' },
  { key: 'last_used_account_bank_transfer', paymentMethod: 'bank_transfer' },
];

export async function deleteAccount(db: DbClient, id: string): Promise<AccountDeletionFallback> {
  const result = await db.withExclusiveTransaction(async (txDb) => {
    const target = await getAccount(txDb, id);
    if (!target) throw new ValidationError('Account not found');
    const fallback = await resolveAccountDeletionFallback(txDb, target);
    const openingDelta =
      target.type === 'credit_card' && fallback.isCashFallback
        ? -target.openingBalancePaise
        : target.openingBalancePaise;
    if (!Number.isSafeInteger(fallback.account.openingBalancePaise + openingDelta)) {
      throw new ValidationError('Account opening balance is too large to migrate');
    }
    await txDb.run(
      'UPDATE accounts SET opening_balance_paise = opening_balance_paise + ?, updated_at = ? WHERE id = ?',
      [openingDelta, nowIso(), fallback.account.id],
    );

    await txDb.run('UPDATE transactions SET account_id = ? WHERE account_id = ?', [
      fallback.account.id,
      id,
    ]);
    await txDb.run(
      'UPDATE transactions SET counterparty_account_id = ? WHERE counterparty_account_id = ?',
      [fallback.account.id, id],
    );
    const migratingRecurring = await txDb.all<{ id: string; payment_method: PaymentMethod | null }>(
      'SELECT id, payment_method FROM recurring_transactions WHERE account_id = ?',
      [id],
    );
    await txDb.run('UPDATE recurring_transactions SET account_id = ? WHERE account_id = ?', [
      fallback.account.id,
      id,
    ]);
    if (fallback.account.type === 'cash') {
      for (const row of migratingRecurring) {
        if (!isAccountCompatibleWithPaymentMethod('cash', row.payment_method)) {
          await txDb.run(
            'UPDATE recurring_transactions SET payment_method = ?, updated_at = ? WHERE id = ?',
            ['cash', nowIso(), row.id],
          );
        }
      }
    }

    await txDb.run('UPDATE loans SET account_id = ? WHERE account_id = ?', [
      fallback.account.id,
      id,
    ]);
    await txDb.run('UPDATE loan_repayments SET account_id = ? WHERE account_id = ?', [
      fallback.account.id,
      id,
    ]);
    await txDb.run('UPDATE loan_activities SET account_id = ? WHERE account_id = ?', [
      fallback.account.id,
      id,
    ]);

    await txDb.run('UPDATE pending_sms_transactions SET account_id = ? WHERE account_id = ?', [
      fallback.account.id,
      id,
    ]);
    await txDb.run(
      'UPDATE pending_sms_transactions SET counterparty_account_id = ? WHERE counterparty_account_id = ?',
      [fallback.account.id, id],
    );
    await txDb.run(
      'UPDATE sms_transfer_candidates SET source_account_id = ? WHERE source_account_id = ?',
      [fallback.account.id, id],
    );
    await txDb.run(
      'UPDATE sms_transfer_candidates SET destination_account_id = ? WHERE destination_account_id = ?',
      [fallback.account.id, id],
    );
    await txDb.run(
      `UPDATE sms_transfer_candidates
       SET status = 'rejected', updated_at = ?
       WHERE status = 'pending' AND source_account_id = destination_account_id`,
      [nowIso()],
    );

    for (const setting of STORED_ACCOUNT_SETTINGS) {
      const row = await txDb.get<{ value: string }>(
        'SELECT value FROM app_settings WHERE key = ?',
        [setting.key],
      );
      if (row?.value !== id) continue;
      const replacement =
        !setting.paymentMethod ||
        isAccountCompatibleWithPaymentMethod(fallback.account.type, setting.paymentMethod)
          ? fallback.account.id
          : '';
      await txDb.run('UPDATE app_settings SET value = ? WHERE key = ?', [replacement, setting.key]);
    }

    await txDb.run('DELETE FROM accounts WHERE id = ?', [id]);
    return fallback;
  });

  refreshWidgetAfterCommit();
  await notifyDataChanged();
  return result;
}
