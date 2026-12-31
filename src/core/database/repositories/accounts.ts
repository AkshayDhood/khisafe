import { nowIso } from '../../../shared/utils/dates';
import { createId } from '../../../shared/utils/ids';
import {
  isAccountCompatibleWithPaymentMethod,
  ValidationError,
} from '../../../shared/utils/validation';
import type { Account, AccountType, PaymentMethod } from '../../../shared/types/domain';
import { PREDEFINED_INDIAN_BANKS } from '../../../shared/constants/indianBanks';
import { assertPaise } from '../../../shared/utils/money';
import { normalizeCreditCardBillingConfig } from '../../../features/accounts/services/creditCardBilling';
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
  type: AccountType,
  excludeAccountId?: string,
): Promise<void> {
  if (!institutionCode) return;
  const existing = excludeAccountId
    ? await db.get<{ id: string; name: string }>(
        `SELECT id, name FROM accounts
         WHERE is_archived = 0 AND type = ? AND UPPER(TRIM(institution_code)) = ? AND id <> ?
         LIMIT 1`,
        [type, institutionCode, excludeAccountId],
      )
    : await db.get<{ id: string; name: string }>(
        `SELECT id, name FROM accounts
         WHERE is_archived = 0 AND type = ? AND UPPER(TRIM(institution_code)) = ?
         LIMIT 1`,
        [type, institutionCode],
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
    billingCycleClosingDay?: number | null;
    paymentDueDay?: number | null;
    advanceReminderEnabled?: boolean;
    reminderDaysBefore?: number;
    dueDateReminderEnabled?: boolean;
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
  const billing = normalizeCreditCardBillingConfig(input.type, {
    billingCycleClosingDay: input.billingCycleClosingDay,
    paymentDueDay: input.paymentDueDay,
    advanceReminderEnabled: input.advanceReminderEnabled,
    reminderDaysBefore: input.reminderDaysBefore,
    dueDateReminderEnabled: input.dueDateReminderEnabled,
  });
  await assertNoActiveDuplicateInstitution(db, institutionCode, input.type);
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
    billingCycleClosingDay: billing.billingCycleClosingDay,
    paymentDueDay: billing.paymentDueDay,
    advanceReminderEnabled: billing.advanceReminderEnabled,
    reminderDaysBefore: billing.reminderDaysBefore,
    dueDateReminderEnabled: billing.dueDateReminderEnabled,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  await db.run(
    `INSERT INTO accounts (
       id, name, type, opening_balance_paise, credit_limit_paise, is_archived,
       institution_code, institution_name, last_four_digits,
       billing_cycle_closing_day, payment_due_day, advance_reminder_enabled,
       reminder_days_before, due_date_reminder_enabled,
       created_at, updated_at
     )
     VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      account.id,
      account.name,
      account.type,
      account.openingBalancePaise,
      account.creditLimitPaise,
      account.institutionCode,
      account.institutionName,
      account.lastFourDigits,
      account.billingCycleClosingDay,
      account.paymentDueDay,
      account.advanceReminderEnabled ? 1 : 0,
      account.reminderDaysBefore,
      account.dueDateReminderEnabled ? 1 : 0,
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
    billingCycleClosingDay?: number | null;
    paymentDueDay?: number | null;
    advanceReminderEnabled?: boolean;
    reminderDaysBefore?: number;
    dueDateReminderEnabled?: boolean;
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
  const billing = normalizeCreditCardBillingConfig(
    existing?.type ?? 'cash',
    {
      billingCycleClosingDay: input.billingCycleClosingDay,
      paymentDueDay: input.paymentDueDay,
      advanceReminderEnabled: input.advanceReminderEnabled,
      reminderDaysBefore: input.reminderDaysBefore,
      dueDateReminderEnabled: input.dueDateReminderEnabled,
    },
    existing
      ? {
          billingCycleClosingDay: existing.billing_cycle_closing_day,
          paymentDueDay: existing.payment_due_day,
          advanceReminderEnabled: Boolean(existing.advance_reminder_enabled),
          reminderDaysBefore: existing.reminder_days_before,
          dueDateReminderEnabled: Boolean(existing.due_date_reminder_enabled),
        }
      : undefined,
  );
  if (existing && existing.is_archived === 0) {
    await assertNoActiveDuplicateInstitution(
      db,
      normalizeInstitutionCode(institutionCode),
      existing.type,
      id,
    );
  }
  await db.run(
    `UPDATE accounts
     SET name = ?, opening_balance_paise = ?, credit_limit_paise = ?,
         institution_code = ?, institution_name = ?, last_four_digits = ?,
         billing_cycle_closing_day = ?, payment_due_day = ?,
         advance_reminder_enabled = ?, reminder_days_before = ?,
         due_date_reminder_enabled = ?, updated_at = ?
     WHERE id = ?`,
    [
      input.name.trim(),
      input.openingBalancePaise,
      input.creditLimitPaise ?? null,
      institutionCode,
      institutionName,
      lastFourDigits,
      billing.billingCycleClosingDay,
      billing.paymentDueDay,
      billing.advanceReminderEnabled ? 1 : 0,
      billing.reminderDaysBefore,
      billing.dueDateReminderEnabled ? 1 : 0,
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

  if (!archived && existing) {
    await assertNoActiveDuplicateInstitution(
      db,
      normalizeInstitutionCode(existing.institution_code),
      existing.type,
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

  if (archived) {
    const [defaultAccountRow, defaultCardRow] = await Promise.all([
      db.get<{ value: string }>("SELECT value FROM app_settings WHERE key = 'default_account_id'"),
      db.get<{ value: string }>(
        "SELECT value FROM app_settings WHERE key = 'default_credit_card_id'",
      ),
    ]);
    if (defaultAccountRow?.value === id) {
      throw new ValidationError(
        'Default account cannot be archived. Select another default account first.',
      );
    }
    if (defaultCardRow?.value === id) {
      throw new ValidationError(
        'Default credit card cannot be archived. Select another default credit card first.',
      );
    }
    if (
      existing?.type === 'credit_card' &&
      existing.is_archived === 0 &&
      !(await db.get<{ id: string }>(
        "SELECT id FROM accounts WHERE type = 'credit_card' AND is_archived = 0 AND id <> ? LIMIT 1",
        [id],
      ))
    ) {
      throw new ValidationError('At least one active credit card must exist');
    }
  }

  await db.run('UPDATE accounts SET is_archived = ?, updated_at = ? WHERE id = ?', [
    archived ? 1 : 0,
    nowIso(),
    id,
  ]);
  await notifyDataChanged('accounts');
}

export async function repairAccountAndCreditCardDefaults(
  db: DbClient,
  options: { createMissingFallbacks?: boolean } = {},
): Promise<{
  repairedAccount: boolean;
  repairedCreditCard: boolean;
  createdAccount: boolean;
  createdCreditCard: boolean;
}> {
  const outcome = await db.withExclusiveTransaction(async (txDb) => {
    const [defaultAccRow, defaultCardRow, cardOnboardingRow] = await Promise.all([
      txDb.get<{ value: string }>(
        "SELECT value FROM app_settings WHERE key = 'default_account_id'",
      ),
      txDb.get<{ value: string }>(
        "SELECT value FROM app_settings WHERE key = 'default_credit_card_id'",
      ),
      txDb.get<{ value: string }>(
        "SELECT value FROM app_settings WHERE key = 'credit_card_onboarding_completed'",
      ),
    ]);

    let repairedAccount = false;
    let repairedCreditCard = false;
    let createdAccount = false;
    let createdCreditCard = false;

    const currentDefaultAcc = defaultAccRow?.value
      ? await txDb.get<AccountRow>(
          "SELECT * FROM accounts WHERE id = ? AND is_archived = 0 AND type IN ('bank', 'cash')",
          [defaultAccRow.value],
        )
      : undefined;

    if (!currentDefaultAcc) {
      let replacement = await txDb.get<AccountRow>(
        `SELECT * FROM accounts
         WHERE is_archived = 0 AND type = 'bank'
         ORDER BY created_at ASC, id ASC LIMIT 1`,
      );
      if (!replacement) {
        replacement = await txDb.get<AccountRow>(
          `SELECT * FROM accounts
           WHERE is_archived = 0 AND type = 'cash'
           ORDER BY created_at ASC, id ASC LIMIT 1`,
        );
      }
      if (!replacement && options.createMissingFallbacks !== false) {
        const created = await createAccount(
          txDb,
          { name: 'Bank Account', type: 'bank', openingBalancePaise: 0 },
          { notify: false },
        );
        createdAccount = true;
        replacement = {
          id: created.id,
          name: created.name,
          type: created.type,
          opening_balance_paise: created.openingBalancePaise,
          credit_limit_paise: created.creditLimitPaise,
          institution_code: created.institutionCode,
          institution_name: created.institutionName,
          last_four_digits: created.lastFourDigits,
          billing_cycle_closing_day: created.billingCycleClosingDay,
          payment_due_day: created.paymentDueDay,
          advance_reminder_enabled: created.advanceReminderEnabled ? 1 : 0,
          reminder_days_before: created.reminderDaysBefore,
          due_date_reminder_enabled: created.dueDateReminderEnabled ? 1 : 0,
          is_archived: 0,
          created_at: created.createdAt,
          updated_at: created.updatedAt,
        };
      }
      if (replacement) {
        await txDb.run(
          `INSERT INTO app_settings (key, value) VALUES ('default_account_id', ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
          [replacement.id],
        );
        repairedAccount = true;
      }
    }

    const currentDefaultCard = defaultCardRow?.value
      ? await txDb.get<AccountRow>(
          "SELECT * FROM accounts WHERE id = ? AND is_archived = 0 AND type = 'credit_card'",
          [defaultCardRow.value],
        )
      : undefined;

    if (!currentDefaultCard) {
      let replacementCard = await txDb.get<AccountRow>(
        `SELECT * FROM accounts
         WHERE is_archived = 0 AND type = 'credit_card'
         ORDER BY created_at ASC, id ASC LIMIT 1`,
      );
      const shouldCreateCardFallback =
        options.createMissingFallbacks === true || cardOnboardingRow?.value === '1';
      if (!replacementCard && shouldCreateCardFallback) {
        const created = await createAccount(
          txDb,
          { name: 'Credit Card', type: 'credit_card', openingBalancePaise: 0 },
          { notify: false },
        );
        createdCreditCard = true;
        replacementCard = {
          id: created.id,
          name: created.name,
          type: created.type,
          opening_balance_paise: created.openingBalancePaise,
          credit_limit_paise: created.creditLimitPaise,
          institution_code: created.institutionCode,
          institution_name: created.institutionName,
          last_four_digits: created.lastFourDigits,
          billing_cycle_closing_day: created.billingCycleClosingDay,
          payment_due_day: created.paymentDueDay,
          advance_reminder_enabled: created.advanceReminderEnabled ? 1 : 0,
          reminder_days_before: created.reminderDaysBefore,
          due_date_reminder_enabled: created.dueDateReminderEnabled ? 1 : 0,
          is_archived: 0,
          created_at: created.createdAt,
          updated_at: created.updatedAt,
        };
      }
      if (replacementCard) {
        await txDb.run(
          `INSERT INTO app_settings (key, value) VALUES ('default_credit_card_id', ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
          [replacementCard.id],
        );
        repairedCreditCard = true;
      }
    }

    return { repairedAccount, repairedCreditCard, createdAccount, createdCreditCard };
  });

  if (outcome.createdAccount || outcome.createdCreditCard) {
    await notifyDataChanged('accounts');
  }
  if (outcome.repairedAccount || outcome.repairedCreditCard) {
    await notifyDataChanged('settings');
  }
  return outcome;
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
  const [defaultAccountRow, defaultCardRow] = await Promise.all([
    db.get<{ value: string }>("SELECT value FROM app_settings WHERE key = 'default_account_id'"),
    db.get<{ value: string }>(
      "SELECT value FROM app_settings WHERE key = 'default_credit_card_id'",
    ),
  ]);
  if (target.type === 'credit_card') {
    if (defaultCardRow?.value === target.id) {
      throw new ValidationError(
        'Default credit card cannot be deleted. Select another default credit card first.',
      );
    }
    const otherCards = await db.all<AccountRow>(
      `SELECT * FROM accounts
       WHERE type = 'credit_card' AND is_archived = 0 AND id <> ?
       ORDER BY created_at ASC, id ASC`,
      [target.id],
    );
    if (otherCards.length === 0) {
      throw new ValidationError('At least one credit card must exist.');
    }
    const preferred = otherCards.find((row) => row.id === defaultCardRow?.value);
    return { account: mapAccount(preferred ?? otherCards[0]!), isCashFallback: false };
  }

  if (defaultAccountRow?.value === target.id) {
    throw new ValidationError(
      'Default account cannot be deleted. Select another default account first.',
    );
  }
  const otherNonCardAccounts = await db.all<{ id: string }>(
    `SELECT id FROM accounts
     WHERE type <> 'credit_card' AND is_archived = 0 AND id <> ?`,
    [target.id],
  );
  if (otherNonCardAccounts.length === 0) {
    throw new ValidationError('At least one account must exist.');
  }
  const sameTypeRows = await db.all<AccountRow>(
    `SELECT * FROM accounts
     WHERE type = ? AND is_archived = 0 AND id <> ?
     ORDER BY created_at ASC, id ASC`,
    [target.type, target.id],
  );
  const preferred = sameTypeRows.find((row) => row.id === defaultAccountRow?.value);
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
    preferredCashRows.find((row) => row.id === defaultAccountRow?.value) ?? preferredCashRows[0];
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

    await txDb.run('UPDATE pending_transactions SET account_id = ? WHERE account_id = ?', [
      fallback.account.id,
      id,
    ]);
    await txDb.run(
      'UPDATE pending_transactions SET counterparty_account_id = ? WHERE counterparty_account_id = ?',
      [fallback.account.id, id],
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
