import type { AccountType, AppSettings, ThemeMode } from '../../../shared/types/domain';
import {
  ValidationError,
  isAccountCompatibleWithPaymentMethod as isCompatibleWithMethod,
} from '../../../shared/utils/validation';
import type { DbClient } from '../connection/adapter';
import { notifyDataChanged } from '../initialization/notify';
import { updateNativeSmsDetectionEnabled } from '../connection/databaseReadiness';
import { refreshWidgetAfterCommit } from './transactions';

const KEYS = {
  hideAmounts: 'hide_amounts',
  themeMode: 'theme_mode',
  defaultAccountId: 'default_account_id',
  defaultCreditCardId: 'default_credit_card_id',
  defaultExpenseAccountId: 'default_expense_account_id',
  defaultIncomeAccountId: 'default_income_account_id',
  bankAccountOnboardingCompleted: 'bank_account_onboarding_completed',
  creditCardOnboardingCompleted: 'credit_card_onboarding_completed',
  smsDetectionEnabled: 'sms_detection_enabled',
  smsAutoAddTransactionsEnabled: 'sms_auto_add_transactions_enabled',
  customSmsRulesEnabled: 'custom_sms_rules_enabled',
  notificationsEnabled: 'notifications_enabled',
  notificationTime: 'notification_time',
  smsLastReceivedAt: 'sms_last_received_at',
  smsLastProcessingStatus: 'sms_last_processing_status',
  smsLastFailureReason: 'sms_last_failure_reason',
} as const;

export async function getAppSettings(db: DbClient): Promise<AppSettings> {
  const keys = [
    KEYS.hideAmounts,
    KEYS.themeMode,
    KEYS.defaultAccountId,
    KEYS.defaultCreditCardId,
    KEYS.defaultExpenseAccountId,
    KEYS.defaultIncomeAccountId,
    KEYS.bankAccountOnboardingCompleted,
    KEYS.creditCardOnboardingCompleted,
    KEYS.smsDetectionEnabled,
    KEYS.smsAutoAddTransactionsEnabled,
    KEYS.smsLastReceivedAt,
    KEYS.smsLastProcessingStatus,
    KEYS.smsLastFailureReason,
    KEYS.notificationsEnabled,
    KEYS.notificationTime,
  ];
  const rows = await db.all<{ key: string; value: string }>(
    `SELECT key, value FROM app_settings WHERE key IN (${keys.map(() => '?').join(', ')})`,
    keys,
  );
  const map = new Map(rows.map((row) => [row.key, row.value]));
  const theme = map.get(KEYS.themeMode);
  return {
    hideAmounts: map.get(KEYS.hideAmounts) === '1',
    themeMode: theme === 'light' || theme === 'dark' || theme === 'system' ? theme : 'system',
    defaultAccountId: emptyToNull(map.get(KEYS.defaultAccountId)),
    defaultCreditCardId: emptyToNull(map.get(KEYS.defaultCreditCardId)),
    defaultExpenseAccountId: emptyToNull(map.get(KEYS.defaultExpenseAccountId)),
    defaultIncomeAccountId: emptyToNull(map.get(KEYS.defaultIncomeAccountId)),
    bankAccountOnboardingCompleted: map.get(KEYS.bankAccountOnboardingCompleted) === '1',
    creditCardOnboardingCompleted: map.get(KEYS.creditCardOnboardingCompleted) === '1',
    smsDetectionEnabled: map.get(KEYS.smsDetectionEnabled) === '1',
    smsAutoAddTransactionsEnabled:
      map.get(KEYS.smsDetectionEnabled) === '1' &&
      map.get(KEYS.smsAutoAddTransactionsEnabled) === '1',
    smsLastReceivedAt: map.get(KEYS.smsLastReceivedAt) ?? null,
    smsLastProcessingStatus: map.get(KEYS.smsLastProcessingStatus) ?? null,
    smsLastFailureReason: map.get(KEYS.smsLastFailureReason) ?? null,
    notificationsEnabled: map.get(KEYS.notificationsEnabled) === '1',
    notificationTime: map.get(KEYS.notificationTime) ?? '09:00',
  };
}

export async function setSetting(
  db: DbClient,
  key: string,
  value: string,
  options: { notify?: boolean } = {},
): Promise<void> {
  await db.run(
    `INSERT INTO app_settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [key, value],
  );
  if (options.notify !== false) {
    await notifyDataChanged('settings');
  }
}

export async function setHideAmounts(db: DbClient, hide: boolean): Promise<void> {
  await setSetting(db, KEYS.hideAmounts, hide ? '1' : '0');
  refreshWidgetAfterCommit();
}

export async function setThemeMode(db: DbClient, mode: ThemeMode): Promise<void> {
  await setSetting(db, KEYS.themeMode, mode);
}

export async function setDefaultAccount(
  db: DbClient,
  accountId: string | null,
  options: { notify?: boolean } = {},
): Promise<void> {
  const trimmed = accountId?.trim() ?? '';
  if (!trimmed) {
    throw new ValidationError('Default account is required');
  }
  await db.withExclusiveTransaction(async (txDb) => {
    const account = await txDb.get<{ id: string; type: AccountType; is_archived: number }>(
      'SELECT id, type, is_archived FROM accounts WHERE id = ?',
      [trimmed],
    );
    if (!account) {
      throw new ValidationError('Default account does not exist');
    }
    if (account.is_archived === 1) {
      throw new ValidationError('Default account must be active');
    }
    if (account.type === 'credit_card') {
      throw new ValidationError('Default account must be an active cash or bank account');
    }
    await setSetting(txDb, KEYS.defaultAccountId, trimmed, { notify: false });
  });
  if (options.notify !== false) {
    await notifyDataChanged('settings');
  }
}

export async function setDefaultCreditCard(
  db: DbClient,
  accountId: string | null,
  options: { notify?: boolean } = {},
): Promise<void> {
  const trimmed = accountId?.trim() ?? '';
  if (!trimmed) {
    throw new ValidationError('Default credit card is required');
  }
  await db.withExclusiveTransaction(async (txDb) => {
    const account = await txDb.get<{ id: string; type: AccountType; is_archived: number }>(
      'SELECT id, type, is_archived FROM accounts WHERE id = ?',
      [trimmed],
    );
    if (!account) {
      throw new ValidationError('Default credit card does not exist');
    }
    if (account.is_archived === 1) {
      throw new ValidationError('Default credit card must be active');
    }
    if (account.type !== 'credit_card') {
      throw new ValidationError('Default credit card must be an active credit card');
    }
    await setSetting(txDb, KEYS.defaultCreditCardId, trimmed, { notify: false });
  });
  if (options.notify !== false) {
    await notifyDataChanged('settings');
  }
}

export async function setBankAccountOnboardingCompleted(
  db: DbClient,
  completed: boolean,
  options: { notify?: boolean } = {},
): Promise<void> {
  await setSetting(db, KEYS.bankAccountOnboardingCompleted, completed ? '1' : '0', options);
}

export async function setCreditCardOnboardingCompleted(
  db: DbClient,
  completed: boolean,
  options: { notify?: boolean } = {},
): Promise<void> {
  await setSetting(db, KEYS.creditCardOnboardingCompleted, completed ? '1' : '0', options);
}

export async function setSmsDetectionEnabled(db: DbClient, enabled: boolean): Promise<void> {
  if (enabled) {
    await setSetting(db, KEYS.smsDetectionEnabled, '1');
  } else {
    await db.run(
      `INSERT INTO app_settings (key, value) VALUES (?, '0'), (?, '0')
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      [KEYS.smsDetectionEnabled, KEYS.smsAutoAddTransactionsEnabled],
    );
    await notifyDataChanged('settings');
  }
  await updateNativeSmsDetectionEnabled(enabled);
}

export async function setSmsAutoAddTransactionsEnabled(
  db: DbClient,
  enabled: boolean,
): Promise<void> {
  const detection = await db.get<{ value: string }>(
    'SELECT value FROM app_settings WHERE key = ?',
    [KEYS.smsDetectionEnabled],
  );
  await setSetting(
    db,
    KEYS.smsAutoAddTransactionsEnabled,
    enabled && detection?.value === '1' ? '1' : '0',
  );
}

export async function setNotificationsEnabled(db: DbClient, enabled: boolean): Promise<void> {
  await setSetting(db, KEYS.notificationsEnabled, enabled ? '1' : '0');
}

export async function setNotificationTime(db: DbClient, time: string): Promise<void> {
  if (!/^([01]\d|2[0-3]):([0-5]\d)$/.test(time)) {
    throw new Error('Enter a time in 24-hour HH:mm format');
  }
  await setSetting(db, KEYS.notificationTime, time);
}

export async function setCustomSmsRulesEnabled(db: DbClient, enabled: boolean): Promise<void> {
  await setSetting(db, KEYS.customSmsRulesEnabled, enabled ? '1' : '0');
}

export async function getCustomSmsRulesEnabled(db: DbClient): Promise<boolean> {
  const result = await db.get<{ value: string }>('SELECT value FROM app_settings WHERE key = ?', [
    KEYS.customSmsRulesEnabled,
  ]);
  return result?.value === '1';
}

function emptyToNull(value: string | undefined): string | null {
  return value ? value : null;
}

export const REMEMBERED_PAYMENT_METHODS = [
  'cash',
  'upi',
  'debit_card',
  'credit_card',
  'bank_transfer',
] as const;

export type RememberedPaymentMethod = (typeof REMEMBERED_PAYMENT_METHODS)[number];

function lastUsedAccountKey(paymentMethod: RememberedPaymentMethod): string {
  return `last_used_account_${paymentMethod}`;
}

function isAccountCompatibleWithPaymentMethod(
  accountType: AccountType,
  paymentMethod: RememberedPaymentMethod,
): boolean {
  return isCompatibleWithMethod(accountType, paymentMethod);
}

export async function setLastUsedAccountForPaymentMethod(
  db: DbClient,
  paymentMethod: RememberedPaymentMethod,
  accountId: string | null,
  options: { notify?: boolean } = {},
): Promise<void> {
  const key = lastUsedAccountKey(paymentMethod);
  const trimmed = accountId?.trim() ?? '';
  if (!trimmed) {
    await setSetting(db, key, '', options);
    return;
  }
  const account = await db.get<{ id: string; type: AccountType; is_archived: number }>(
    'SELECT id, type, is_archived FROM accounts WHERE id = ?',
    [trimmed],
  );
  if (!account) {
    throw new ValidationError('Remembered account does not exist');
  }
  if (account.is_archived === 1) {
    throw new ValidationError('Remembered account must be active');
  }
  if (!isAccountCompatibleWithPaymentMethod(account.type, paymentMethod)) {
    throw new ValidationError(`Selected account is not compatible with ${paymentMethod}`);
  }
  await setSetting(db, key, trimmed, options);
}

export async function getLastUsedAccountsByPaymentMethod(
  db: DbClient,
): Promise<Record<RememberedPaymentMethod, string | null>> {
  const keys = REMEMBERED_PAYMENT_METHODS.map(lastUsedAccountKey);
  const rows = await db.all<{ key: string; value: string }>(
    `SELECT key, value FROM app_settings WHERE key IN (${keys.map(() => '?').join(', ')})`,
    keys,
  );
  const valueByKey = new Map(rows.map((row) => [row.key, row.value]));
  const activeAccounts = await db.all<{ id: string; type: AccountType }>(
    'SELECT id, type FROM accounts WHERE is_archived = 0',
  );
  const activeById = new Map(activeAccounts.map((acc) => [acc.id, acc.type]));

  const result = {} as Record<RememberedPaymentMethod, string | null>;
  for (const method of REMEMBERED_PAYMENT_METHODS) {
    const candidateId = emptyToNull(valueByKey.get(lastUsedAccountKey(method)));
    const accountType = candidateId ? activeById.get(candidateId) : undefined;
    result[method] =
      candidateId && accountType && isAccountCompatibleWithPaymentMethod(accountType, method)
        ? candidateId
        : null;
  }
  return result;
}

export async function getAllSettingsMap(db: DbClient): Promise<Record<string, string>> {
  const rows = await db.all<{ key: string; value: string }>('SELECT key, value FROM app_settings');
  return Object.fromEntries(rows.map((row) => [row.key, row.value]));
}
