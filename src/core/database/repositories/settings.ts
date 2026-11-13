import type { AppSettings, ThemeMode } from '../../../shared/types/domain';
import type { DbClient } from '../connection/adapter';
import { notifyDataChanged } from '../initialization/notify';
import { updateNativeSmsDetectionEnabled } from '../connection/databaseReadiness';

const KEYS = {
  hideAmounts: 'hide_amounts',
  themeMode: 'theme_mode',
  defaultExpenseAccountId: 'default_expense_account_id',
  defaultIncomeAccountId: 'default_income_account_id',
  smsDetectionEnabled: 'sms_detection_enabled',
  customSmsRulesEnabled: 'custom_sms_rules_enabled',
  loanDueNotificationsEnabled: 'loan_due_notifications_enabled',
  loanDueReminderTime: 'loan_due_reminder_time',
} as const;

export async function getAppSettings(db: DbClient): Promise<AppSettings> {
  const rows = await db.all<{ key: string; value: string }>('SELECT key, value FROM app_settings');
  const map = new Map(rows.map((row) => [row.key, row.value]));
  const theme = map.get(KEYS.themeMode);
  return {
    hideAmounts: map.get(KEYS.hideAmounts) === '1',
    biometricLock: false,
    themeMode: theme === 'light' || theme === 'dark' || theme === 'system' ? theme : 'system',
    defaultExpenseAccountId: emptyToNull(map.get(KEYS.defaultExpenseAccountId)),
    defaultIncomeAccountId: emptyToNull(map.get(KEYS.defaultIncomeAccountId)),
    smsDetectionEnabled: map.get(KEYS.smsDetectionEnabled) === '1',
    smsLastReceivedAt: map.get('sms_last_received_at') ?? null,
    smsLastProcessingStatus: map.get('sms_last_processing_status') ?? null,
    smsLastFailureReason: map.get('sms_last_failure_reason') ?? null,
    loanDueNotificationsEnabled: map.get(KEYS.loanDueNotificationsEnabled) === '1',
    loanDueReminderTime: map.get(KEYS.loanDueReminderTime) ?? '09:00',
  };
}

export async function setSetting(db: DbClient, key: string, value: string): Promise<void> {
  await db.run(
    `INSERT INTO app_settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [key, value],
  );
  await notifyDataChanged();
}

export async function setHideAmounts(db: DbClient, hide: boolean): Promise<void> {
  await setSetting(db, KEYS.hideAmounts, hide ? '1' : '0');
}

export async function setThemeMode(db: DbClient, mode: ThemeMode): Promise<void> {
  await setSetting(db, KEYS.themeMode, mode);
}

export async function setDefaultExpenseAccount(
  db: DbClient,
  accountId: string | null,
): Promise<void> {
  await setSetting(db, KEYS.defaultExpenseAccountId, accountId ?? '');
}

export async function setSmsDetectionEnabled(db: DbClient, enabled: boolean): Promise<void> {
  await setSetting(db, KEYS.smsDetectionEnabled, enabled ? '1' : '0');
  await updateNativeSmsDetectionEnabled(enabled);
}

export async function setLoanDueNotificationsEnabled(
  db: DbClient,
  enabled: boolean,
): Promise<void> {
  await setSetting(db, KEYS.loanDueNotificationsEnabled, enabled ? '1' : '0');
}

export async function setLoanDueReminderTime(db: DbClient, time: string): Promise<void> {
  if (!/^([01]\d|2[0-3]):([0-5]\d)$/.test(time)) {
    throw new Error('Enter a time in 24-hour HH:mm format');
  }
  await setSetting(db, KEYS.loanDueReminderTime, time);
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

export async function getAllSettingsMap(db: DbClient): Promise<Record<string, string>> {
  const rows = await db.all<{ key: string; value: string }>('SELECT key, value FROM app_settings');
  return Object.fromEntries(rows.map((row) => [row.key, row.value]));
}
