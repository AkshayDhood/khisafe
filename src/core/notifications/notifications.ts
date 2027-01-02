import * as Notifications from 'expo-notifications';
import { AndroidImportance, AndroidNotificationVisibility } from 'expo-notifications';
import { NativeModules, Platform } from 'react-native';
import { toLocalDateString } from '../../shared/utils/dates';
import {
  buildBirthdayReminderSchedules,
  buildVaultReminderSchedules,
  buildReminderWindowSchedules,
  formatVaultReminderMessage,
  parseReminderTime,
  type BirthdayReminderInput,
  type ReminderWindowSchedule,
  type VaultReminderReconciliation,
  type VaultReminderInput,
} from './notificationReminders';
import type { RecurringDepositReminder } from '../../features/investments/services/recurringDeposits';
import type {
  CreditCardBillReminder,
  LoanEmiReminder,
  MutualFundReminder,
  Loan,
  LoanRepayment,
  RecurringTransaction,
} from '../../shared/types/domain';
import type { DbClient } from '../database/connection/adapter';

const CHANNEL_ID = 'loan-due-reminders';
const CREDIT_CARD_CHANNEL_ID = 'credit-card-reminders';
const BIRTHDAY_CHANNEL_ID = 'birthday-reminders';
const VAULT_REMINDER_CHANNEL_ID = 'vault-reminders';
const CATCH_UP_KEY_PREFIX = 'notif_catchup:';
const RETRY_KEY_PREFIX = 'notif_retry:';
const PERMISSION_STATUS_KEY = 'notif_permission_status';
const MAX_RETRY_ATTEMPTS = 3;
const RETRY_BACKOFF_MS: readonly number[] = [30_000, 120_000];
const CATCH_UP_DELAY_MS = 5_000;
let syncQueue: Promise<void> = Promise.resolve();

type RetryRecord = {
  attempts: number;
  signature: string;
  lastAttemptAt: string;
  nextRetryAt: string | null;
  lastError: string;
};

function catchUpKey(today: string, planKey: string): string {
  return `${CATCH_UP_KEY_PREFIX}${today}:${planKey}`;
}

function retryKey(operationKey: string): string {
  return `${RETRY_KEY_PREFIX}${operationKey}`;
}

async function getRetryRecords(db: DbClient): Promise<Map<string, RetryRecord>> {
  const rows = await db.all<{ key: string; value: string }>(
    'SELECT key, value FROM app_operational_state WHERE key LIKE ?',
    [`${RETRY_KEY_PREFIX}%`],
  );
  const map = new Map<string, RetryRecord>();
  for (const row of rows) {
    try {
      const parsed = JSON.parse(row.value) as Partial<RetryRecord>;
      if (
        typeof parsed.attempts === 'number' &&
        Number.isInteger(parsed.attempts) &&
        parsed.attempts >= 0 &&
        typeof parsed.signature === 'string'
      ) {
        map.set(row.key, {
          attempts: parsed.attempts,
          signature: parsed.signature,
          lastAttemptAt: typeof parsed.lastAttemptAt === 'string' ? parsed.lastAttemptAt : '',
          nextRetryAt: typeof parsed.nextRetryAt === 'string' ? parsed.nextRetryAt : null,
          lastError: typeof parsed.lastError === 'string' ? parsed.lastError : '',
        });
      }
    } catch {
      // Malformed retry record is treated as absent and will be overwritten on next failure/success.
    }
  }
  return map;
}

export async function clearNotificationRetryState(db: DbClient): Promise<void> {
  await db.run('DELETE FROM app_operational_state WHERE key LIKE ?', [`${RETRY_KEY_PREFIX}%`]);
}

export async function getNextScheduledRetryDelayMs(
  db: DbClient,
  nowMs: number = Date.now(),
): Promise<number | null> {
  const records = await getRetryRecords(db);
  let earliestMs: number | null = null;
  for (const record of records.values()) {
    if (record.attempts >= MAX_RETRY_ATTEMPTS || !record.nextRetryAt) continue;
    const retryAtMs = Date.parse(record.nextRetryAt);
    if (!Number.isFinite(retryAtMs)) continue;
    if (earliestMs === null || retryAtMs < earliestMs) {
      earliestMs = retryAtMs;
    }
  }
  if (earliestMs === null) return null;
  return Math.max(0, earliestMs - nowMs);
}

function canAttemptOperation(
  retryRecords: Map<string, RetryRecord>,
  operationKey: string,
  signature: string,
  nowMs: number = Date.now(),
): boolean {
  const record = retryRecords.get(retryKey(operationKey));
  if (!record || record.signature !== signature) return true;
  if (record.attempts >= MAX_RETRY_ATTEMPTS) return false;
  if (record.nextRetryAt) {
    const retryAtMs = Date.parse(record.nextRetryAt);
    if (Number.isFinite(retryAtMs) && nowMs < retryAtMs) {
      return false;
    }
  }
  return true;
}

async function recordOperationFailure(
  db: DbClient,
  retryRecords: Map<string, RetryRecord>,
  operationKey: string,
  signature: string,
  cause: unknown,
): Promise<number> {
  const key = retryKey(operationKey);
  const existing = retryRecords.get(key);
  const previousAttempts = existing && existing.signature === signature ? existing.attempts : 0;
  const attempts = Math.min(MAX_RETRY_ATTEMPTS, previousAttempts + 1);
  const nowMs = Date.now();
  const backoffDelayMs =
    attempts < MAX_RETRY_ATTEMPTS
      ? (RETRY_BACKOFF_MS[attempts - 1] ?? RETRY_BACKOFF_MS[RETRY_BACKOFF_MS.length - 1]!)
      : null;
  const lastError = cause instanceof Error ? cause.message : String(cause);
  const record: RetryRecord = {
    attempts,
    signature,
    lastAttemptAt: new Date(nowMs).toISOString(),
    nextRetryAt: backoffDelayMs !== null ? new Date(nowMs + backoffDelayMs).toISOString() : null,
    lastError,
  };
  retryRecords.set(key, record);
  await db.run(
    `INSERT INTO app_operational_state (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    [key, JSON.stringify(record), record.lastAttemptAt],
  );
  if (attempts >= MAX_RETRY_ATTEMPTS) {
    console.warn(
      `[Notifications] Final failure after ${MAX_RETRY_ATTEMPTS} attempts for ${operationKey}: ${lastError}`,
    );
  }
  return attempts;
}

async function clearOperationFailure(
  db: DbClient,
  retryRecords: Map<string, RetryRecord>,
  operationKey: string,
): Promise<void> {
  const key = retryKey(operationKey);
  if (!retryRecords.has(key)) return;
  retryRecords.delete(key);
  await db.run('DELETE FROM app_operational_state WHERE key = ?', [key]);
}

async function getStoredPermissionStatus(db: DbClient): Promise<'granted' | 'denied' | null> {
  const row = await db.get<{ value: string }>(
    'SELECT value FROM app_operational_state WHERE key = ?',
    [PERMISSION_STATUS_KEY],
  );
  if (row?.value === 'granted' || row?.value === 'denied') return row.value;
  return null;
}

async function setStoredPermissionStatus(
  db: DbClient,
  status: 'granted' | 'denied',
): Promise<void> {
  await db.run(
    `INSERT INTO app_operational_state (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    [PERMISSION_STATUS_KEY, status, new Date().toISOString()],
  );
}

async function getDeliveredCatchUpKeys(db: DbClient, today: string): Promise<Set<string>> {
  const prefix = `${CATCH_UP_KEY_PREFIX}${today}:%`;
  const rows = await db.all<{ key: string }>(
    'SELECT key FROM app_operational_state WHERE key LIKE ?',
    [prefix],
  );
  return new Set(rows.map((row) => row.key));
}

async function markCatchUpScheduled(db: DbClient, today: string, planKey: string): Promise<void> {
  const key = catchUpKey(today, planKey);
  const todayPrefix = `${CATCH_UP_KEY_PREFIX}${today}:%`;
  await db.run('DELETE FROM app_operational_state WHERE key LIKE ? AND key NOT LIKE ?', [
    `${CATCH_UP_KEY_PREFIX}%`,
    todayPrefix,
  ]);
  await db.run(
    `INSERT INTO app_operational_state (key, value, updated_at) VALUES (?, '1', ?)
     ON CONFLICT(key) DO UPDATE SET value = '1', updated_at = excluded.updated_at`,
    [key, new Date().toISOString()],
  );
}

function recordNotificationFailure(
  failures: string[],
  operation: string,
  key: string,
  _cause: unknown,
): void {
  failures.push(`${operation}:${key}`);
}

async function cancelScheduledNotification(
  identifier: string,
  operation: string,
  failures: string[],
): Promise<boolean> {
  try {
    await Notifications.cancelScheduledNotificationAsync(identifier);
    return true;
  } catch (cause) {
    recordNotificationFailure(failures, operation, identifier, cause);
    return false;
  }
}

function throwNotificationFailures(failures: string[]): void {
  if (failures.length > 0) {
    throw new Error(
      `Notification operation completed with ${failures.length} individual failure(s).`,
    );
  }
}

type NativeBirthdayAlarmRecord = {
  id: string;
  birthdayId: string;
  kind: 'birthday_day' | 'advance';
  name: string;
  birthMonth: number;
  birthDay: number;
  advanceDays: number;
  hour: number;
  minute: number;
};

type NativeBirthdayNotificationModule = {
  syncBirthdaySchedules: (records: NativeBirthdayAlarmRecord[]) => Promise<void>;
};

function getNativeBirthdayModule(): NativeBirthdayNotificationModule | null {
  if (Platform.OS !== 'android') return null;
  return (
    (NativeModules.KhisafeBirthdayNotifications as NativeBirthdayNotificationModule | undefined) ??
    null
  );
}

export function nativeBirthdayRecords(
  birthdays: BirthdayReminderInput[],
  time: string,
): NativeBirthdayAlarmRecord[] {
  const parsedTime = parseReminderTime(time);
  if (!parsedTime) return [];
  const records: NativeBirthdayAlarmRecord[] = [];
  for (const birthday of birthdays) {
    const parts = birthday.birthDate.split('-');
    const month = Number(parts[parts.length - 2]);
    const day = Number(parts[parts.length - 1]);
    if (!month || !day || month < 1 || month > 12 || day < 1 || day > 31) continue;
    const birthdayDayEnabled = birthday.birthdayDayEnabled === true;
    const advanceEnabled = birthday.reminderEnabled && birthday.reminderDaysBefore > 0;
    if (birthdayDayEnabled) {
      records.push({
        id: `birthday:${birthday.birthdayId}:birthday_day`,
        birthdayId: birthday.birthdayId,
        kind: 'birthday_day',
        name: birthday.name,
        birthMonth: month,
        birthDay: day,
        advanceDays: 0,
        hour: parsedTime.hour,
        minute: parsedTime.minute,
      });
    }
    if (advanceEnabled) {
      records.push({
        id: `birthday:${birthday.birthdayId}:advance`,
        birthdayId: birthday.birthdayId,
        kind: 'advance',
        name: birthday.name,
        birthMonth: month,
        birthDay: day,
        advanceDays: birthday.reminderDaysBefore,
        hour: parsedTime.hour,
        minute: parsedTime.minute,
      });
    }
  }
  return records;
}

function planReminderIds(plan: ReminderWindowSchedule): string {
  const emiDetails = plan.loanEmiIds
    .map(
      (id, index) =>
        `${id}:${plan.loanEmiKinds[index] ?? ''}:${plan.loanEmiNames[index] ?? ''}:${plan.loanEmiDueDates[index] ?? ''}:${plan.loanEmiReminderDays[index] ?? 0}`,
    )
    .sort()
    .join(',');
  const base = `${[...plan.loanIds].sort().join(',')}|${emiDetails}|${[...plan.recurringIds].sort().join(',')}`;
  const withRd = plan.rdIds.length ? `${base}|${[...plan.rdIds].sort().join(',')}` : base;
  const withMf = plan.mfIds.length ? `${withRd}|${[...plan.mfIds].sort().join(',')}` : withRd;
  return plan.creditCardAccountIds.length
    ? `${withMf}|cc:${plan.creditCardAccountIds
        .map(
          (id, index) =>
            `${id}:${plan.creditCardDueDates[index] ?? ''}:${plan.creditCardReminderDays[index] ?? 0}`,
        )
        .sort()
        .join(',')}`
    : withMf;
}

function notificationKey(type: string, key: string): string {
  return `${type}:${key}`;
}

function financeNotificationContent(
  plan: ReminderWindowSchedule,
  loans: Loan[],
  recurring: RecurringTransaction[],
): { title: string; body: string } {
  const singleRecurring = plan.type === 'recurring_reminder' && plan.recurringIds.length === 1;
  return plan.type === 'loan_due'
    ? {
        title: 'Loan due reminder',
        body:
          plan.loanIds.length === 1
            ? `A ${loans.find((loan) => loan.id === plan.loanIds[0])?.direction === 'lent' ? 'given' : 'taken'} loan is due.`
            : `${plan.loanIds.length} loans are due.`,
      }
    : plan.type === 'loan_emi'
      ? {
          title: plan.loanEmiKinds[0] === 'advance' ? 'Upcoming EMI reminder' : 'EMI due reminder',
          body:
            plan.loanEmiIds.length > 1
              ? plan.loanEmiKinds[0] === 'advance'
                ? `${plan.loanEmiIds.length} upcoming loan EMIs have reminders today.`
                : `${plan.loanEmiIds.length} loan EMIs are due today.`
              : plan.loanEmiKinds[0] === 'advance'
                ? `${plan.loanEmiNames[0] ?? 'Loan'} EMI is due in ${plan.loanEmiReminderDays[0] ?? 1} day${plan.loanEmiReminderDays[0] === 1 ? '' : 's'}.`
                : `${plan.loanEmiNames[0] ?? 'Loan'} EMI is due today.`,
        }
      : plan.type === 'rd_instalment'
        ? {
            title: 'RD instalment due',
            body:
              plan.rdIds.length === 1
                ? `Instalment for ${plan.rdBankNames[0] ?? 'your RD'} is due.`
                : `Instalments for ${plan.rdIds.length} recurring deposits are due.`,
          }
        : plan.type === 'mf_sip'
          ? {
              title: 'SIP instalment due',
              body:
                plan.mfIds.length === 1
                  ? `Instalment for ${plan.mfFundNames[0] ?? 'your mutual fund'} is due.`
                  : `Instalments for ${plan.mfIds.length} mutual funds are due.`,
            }
          : plan.type === 'credit_card_bill_advance'
            ? {
                title: 'Credit card bill reminder',
                body: `${plan.creditCardAccountNames[0] ?? 'Credit card'} payment is due in ${plan.creditCardReminderDays[0] ?? 1} day${plan.creditCardReminderDays[0] === 1 ? '' : 's'}.`,
              }
            : plan.type === 'credit_card_bill_due'
              ? {
                  title: 'Credit card payment due',
                  body: `${plan.creditCardAccountNames[0] ?? 'Credit card'} payment is due today.`,
                }
              : {
                  title: singleRecurring
                    ? recurring.find((item) => item.id === plan.recurringIds[0])?.type === 'expense'
                      ? 'Recurring expense reminder'
                      : 'Recurring income reminder'
                    : 'Recurring reminders',
                  body: singleRecurring
                    ? `${plan.recurringCategoryNames[0]} · Review and confirm to record it.`
                    : `${plan.recurringIds.length} recurring reminders are due.`,
                };
}

function financePlanSignature(
  plan: ReminderWindowSchedule,
  loans: Loan[],
  recurring: RecurringTransaction[],
  time: string,
): string {
  const content = financeNotificationContent(plan, loans, recurring);
  return JSON.stringify({
    planKey: notificationKey(plan.type, plan.key),
    reminderIds: planReminderIds(plan),
    loanIds: [...plan.loanIds].sort(),
    emi: plan.loanEmiIds
      .map((id, index) => ({
        id,
        kind: plan.loanEmiKinds[index],
        name: plan.loanEmiNames[index],
        dueDate: plan.loanEmiDueDates[index],
        days: plan.loanEmiReminderDays[index],
      }))
      .sort((left, right) => left.id.localeCompare(right.id)),
    recurring: plan.recurringIds
      .map((id, index) => ({ id, name: plan.recurringCategoryNames[index] }))
      .sort((left, right) => left.id.localeCompare(right.id)),
    rd: plan.rdIds
      .map((id, index) => ({ id, name: plan.rdBankNames[index] }))
      .sort((left, right) => left.id.localeCompare(right.id)),
    mf: plan.mfIds
      .map((id, index) => ({ id, name: plan.mfFundNames[index] }))
      .sort((left, right) => left.id.localeCompare(right.id)),
    creditCards: plan.creditCardAccountIds
      .map((id, index) => ({
        id,
        name: plan.creditCardAccountNames[index],
        dueDate: plan.creditCardDueDates[index],
        days: plan.creditCardReminderDays[index],
      }))
      .sort((left, right) => left.id.localeCompare(right.id)),
    time,
    triggerAt: plan.triggerDate.toISOString(),
    ...content,
  });
}

async function ensureAndroidNotificationChannels(failures: string[]): Promise<void> {
  if (Platform.OS !== 'android') return;
  for (const [channelId, channel] of [
    [
      CHANNEL_ID,
      {
        name: 'Loan due reminders',
        description: 'Reminders on the due date of active loans',
        importance: AndroidImportance.DEFAULT,
      },
    ],
    [
      CREDIT_CARD_CHANNEL_ID,
      {
        name: 'Credit card reminders',
        description: 'Advance and due-date reminders for credit card payments',
        importance: AndroidImportance.DEFAULT,
      },
    ],
    [
      BIRTHDAY_CHANNEL_ID,
      {
        name: 'Birthday reminders',
        description: 'Reminders for upcoming birthdays',
        importance: AndroidImportance.DEFAULT,
      },
    ],
    [
      VAULT_REMINDER_CHANNEL_ID,
      {
        name: 'Vault reminders',
        description: 'Private one-time Vault reminders',
        importance: AndroidImportance.DEFAULT,
        lockscreenVisibility: AndroidNotificationVisibility.PUBLIC,
      },
    ],
  ] as const) {
    try {
      await Notifications.setNotificationChannelAsync(channelId, channel);
    } catch (cause) {
      recordNotificationFailure(failures, 'channel_setup', channelId, cause);
    }
  }
}

export async function requestNotificationPermission(): Promise<boolean> {
  const failures: string[] = [];
  if (Platform.OS === 'android') {
    await ensureAndroidNotificationChannels(failures);
  }
  const current = await Notifications.getPermissionsAsync();
  const permission =
    current.status === 'granted' ? current : await Notifications.requestPermissionsAsync();
  throwNotificationFailures(failures);
  return permission.status === 'granted';
}

type VaultReminderSyncInput = VaultReminderReconciliation | VaultReminderInput[] | null;

function normalizeVaultReminderReconciliation(
  input: VaultReminderSyncInput,
): VaultReminderReconciliation {
  if (input === null) return { status: 'unavailable' };
  if (Array.isArray(input)) return { status: 'complete', reminders: input };
  return input;
}

export function clearVaultDerivedNotifications(): Promise<void> {
  const operation = syncQueue.then(async () => {
    const failures: string[] = [];
    let scheduled: Notifications.NotificationRequest[] = [];
    try {
      scheduled = await Notifications.getAllScheduledNotificationsAsync();
    } catch (cause) {
      recordNotificationFailure(failures, 'scheduled_list', 'vault_restore_cleanup', cause);
    }

    const nativeBirthday = getNativeBirthdayModule();
    if (nativeBirthday) {
      try {
        await nativeBirthday.syncBirthdaySchedules([]);
      } catch (cause) {
        recordNotificationFailure(
          failures,
          'birthday_schedule_cancel',
          'vault_restore_cleanup',
          cause,
        );
      }
    }

    for (const notification of scheduled) {
      const data = notification.content.data;
      if (
        data?.reminderType !== 'vault_reminder' &&
        data?.reminderType !== 'birthday' &&
        !notification.identifier.startsWith('birthday:')
      ) {
        continue;
      }
      await cancelScheduledNotification(notification.identifier, 'vault_schedule_cancel', failures);
    }
    throwNotificationFailures(failures);
  });
  syncQueue = operation.catch(() => undefined);
  return operation;
}

function vaultReminderPlanSignature(
  plan: ReturnType<typeof buildVaultReminderSchedules>[number],
): string {
  return JSON.stringify({
    planKey: plan.key,
    reminderId: plan.reminderId,
    kind: plan.kind,
    title: plan.title,
    dueDate: plan.dueDate,
    daysUntilDue: plan.daysUntilDue,
    triggerAt: plan.triggerDate.toISOString(),
  });
}

async function reconcileVaultReminderNotifications(
  db: DbClient,
  today: string,
  deliveredCatchUpKeys: Set<string>,
  retryRecords: Map<string, RetryRecord>,
  existing: Notifications.NotificationRequest[],
  input: VaultReminderSyncInput,
  canSchedule: boolean,
  isVaultContentCurrent: () => boolean,
  failures: string[],
): Promise<void> {
  if (!isVaultContentCurrent()) return;
  const reconciliation = normalizeVaultReminderReconciliation(input);
  if (reconciliation.status === 'unavailable') return;

  const now = new Date();
  const plans = buildVaultReminderSchedules({
    reminders: reconciliation.reminders,
    now,
    today,
    includeSameDayCatchUp: true,
  });
  const desired = new Map(plans.map((plan) => [plan.key, plan]));
  const unreadableIds = new Set(
    reconciliation.status === 'partial' ? reconciliation.unreadableReminderIds : [],
  );
  const existingVault = existing.filter(
    (notification) => notification.content.data?.reminderType === 'vault_reminder',
  );
  const retained = new Map<string, Notifications.NotificationRequest>();

  for (const notification of existingVault) {
    if (!isVaultContentCurrent()) return;
    const data = notification.content.data;
    const reminderId = typeof data?.reminderId === 'string' ? data.reminderId : null;
    if (reminderId && unreadableIds.has(reminderId)) continue;

    const key = typeof data?.planKey === 'string' ? data.planKey : null;
    const plan = key ? desired.get(key) : undefined;
    if (!plan || !key || retained.has(key)) {
      if (
        !(await cancelScheduledNotification(
          notification.identifier,
          'vault_schedule_cancel',
          failures,
        )) &&
        plan &&
        key
      ) {
        retained.set(key, notification);
      }
      continue;
    }

    if (
      data?.planSignature !== vaultReminderPlanSignature(plan) ||
      notification.content.title !== plan.title ||
      notification.content.body !==
        formatVaultReminderMessage(plan.title, plan.kind, plan.daysUntilDue)
    ) {
      if (
        !(await cancelScheduledNotification(
          notification.identifier,
          'vault_schedule_cancel',
          failures,
        ))
      ) {
        retained.set(key, notification);
      }
      continue;
    }
    retained.set(key, notification);
  }

  if (!canSchedule) return;
  for (const plan of plans) {
    if (!isVaultContentCurrent()) return;
    if (retained.has(plan.key)) continue;
    const isCatchUp = Boolean(plan.isCatchUp);
    if (isCatchUp && deliveredCatchUpKeys.has(catchUpKey(today, plan.key))) continue;
    const signature = vaultReminderPlanSignature(plan);
    const opKey = `vault:${plan.key}`;
    if (!canAttemptOperation(retryRecords, opKey, signature)) continue;
    const triggerDate = isCatchUp ? new Date(Date.now() + CATCH_UP_DELAY_MS) : plan.triggerDate;
    try {
      await Notifications.scheduleNotificationAsync({
        content: {
          title: plan.title,
          body: formatVaultReminderMessage(plan.title, plan.kind, plan.daysUntilDue),
          data: {
            reminderType: 'vault_reminder',
            reminderId: plan.reminderId,
            planKey: plan.key,
            planSignature: signature,
          },
        },
        trigger: {
          type: Notifications.SchedulableTriggerInputTypes.DATE,
          date: triggerDate,
          ...(Platform.OS === 'android' ? { channelId: VAULT_REMINDER_CHANNEL_ID } : {}),
        },
      });
      await clearOperationFailure(db, retryRecords, opKey);
      if (isCatchUp) {
        await markCatchUpScheduled(db, today, plan.key);
        deliveredCatchUpKeys.add(catchUpKey(today, plan.key));
      }
    } catch (cause) {
      await recordOperationFailure(db, retryRecords, opKey, signature, cause);
      recordNotificationFailure(failures, 'vault_schedule', plan.key, cause);
    }
  }
}

export function syncNotifications(
  db: DbClient,
  loans: Loan[],
  repayments: LoanRepayment[],
  recurring: RecurringTransaction[],
  categoryNames: Map<string, string>,
  enabled: boolean,
  time: string,
  rdReminders: RecurringDepositReminder[] = [],
  mfReminders: MutualFundReminder[] = [],
  birthdayReminders: BirthdayReminderInput[] | null = null,
  birthdayNotificationsEnabled = true,
  emiReminders: LoanEmiReminder[] = [],
  vaultReminders: VaultReminderSyncInput = null,
  isVaultContentCurrent: () => boolean = () => true,
  creditCardBillReminders: CreditCardBillReminder[] = [],
  failedFinanceTypes: ReadonlySet<ReminderWindowSchedule['type']> = new Set(),
): Promise<void> {
  const operation = syncQueue.then(() =>
    syncNotificationsNow(
      db,
      loans,
      repayments,
      recurring,
      categoryNames,
      enabled,
      time,
      rdReminders,
      mfReminders,
      birthdayReminders,
      birthdayNotificationsEnabled,
      emiReminders,
      vaultReminders,
      isVaultContentCurrent,
      creditCardBillReminders,
      failedFinanceTypes,
    ),
  );
  syncQueue = operation.catch(() => undefined);
  return operation;
}

async function syncNotificationsNow(
  db: DbClient,
  loans: Loan[],
  repayments: LoanRepayment[],
  recurring: RecurringTransaction[],
  categoryNames: Map<string, string>,
  enabled: boolean,
  time: string,
  rdReminders: RecurringDepositReminder[],
  mfReminders: MutualFundReminder[],
  birthdayReminders: BirthdayReminderInput[] | null = null,
  birthdayNotificationsEnabled = true,
  emiReminders: LoanEmiReminder[] = [],
  vaultReminders: VaultReminderSyncInput = null,
  isVaultContentCurrent: () => boolean = () => true,
  creditCardBillReminders: CreditCardBillReminder[] = [],
  failedFinanceTypes: ReadonlySet<ReminderWindowSchedule['type']> = new Set(),
): Promise<void> {
  const failures: string[] = [];
  let retryRecords = new Map<string, RetryRecord>();
  let retryStateAvailable = true;
  try {
    retryRecords = await getRetryRecords(db);
  } catch (cause) {
    retryStateAvailable = false;
    console.warn(
      `[Notifications] Failed to load retry state; preserving existing schedules and skipping retryable operations: ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
    );
    recordNotificationFailure(failures, 'retry_state_read', 'notifications', cause);
  }
  let scheduled: Notifications.NotificationRequest[] = [];
  let expoListFailed = false;
  try {
    scheduled = await Notifications.getAllScheduledNotificationsAsync();
  } catch (cause) {
    expoListFailed = true;
    recordNotificationFailure(failures, 'scheduled_list', 'notifications', cause);
  }
  if (enabled) {
    let permissionGranted = false;
    let permissionCheckFailed = false;
    try {
      permissionGranted = (await Notifications.getPermissionsAsync()).status === 'granted';
    } catch (cause) {
      permissionCheckFailed = true;
      recordNotificationFailure(failures, 'permission_check', 'notifications', cause);
    }
    if (permissionCheckFailed) {
      throw new Error(
        'Notification permission could not be verified; scheduled reminders were left unchanged.',
      );
    }
    if (!permissionGranted) {
      let previousStatus: 'granted' | 'denied' | null = null;
      try {
        previousStatus = await getStoredPermissionStatus(db);
        await setStoredPermissionStatus(db, 'denied');
      } catch (cause) {
        recordNotificationFailure(failures, 'permission_state_write', 'denied', cause);
      }
      for (const notification of scheduled) {
        if (notification.content.data?.reminderType !== 'vault_reminder') continue;
        await cancelScheduledNotification(
          notification.identifier,
          'vault_permission_cancel',
          failures,
        );
      }
      if (previousStatus !== 'denied') {
        if (failures.length > 0) {
          throw new Error(
            `Allow notifications in device settings to receive reminders. ${failures.length} reconciliation step(s) also failed.`,
          );
        }
        throw new Error('Allow notifications in device settings to receive reminders');
      }
      return;
    }
    try {
      await setStoredPermissionStatus(db, 'granted');
    } catch (cause) {
      recordNotificationFailure(failures, 'permission_state_write', 'granted', cause);
    }
  }

  const canSyncVault = isVaultContentCurrent;
  const existing = scheduled.filter(
    (notification) =>
      typeof notification.content.data?.loanDueKey === 'string' ||
      typeof notification.content.data?.recurringId === 'string' ||
      typeof notification.content.data?.reminderWindowKey === 'string' ||
      typeof notification.content.data?.reminderType === 'string' ||
      notification.identifier.startsWith('birthday:'),
  );
  const existingFinance = existing.filter(
    (n) =>
      n.content.data?.reminderType !== 'birthday' &&
      n.content.data?.reminderType !== 'vault_reminder' &&
      !n.identifier.startsWith('birthday:'),
  );
  const existingBirthdayNotifications = existing.filter(
    (n) => n.content.data?.reminderType === 'birthday' || n.identifier.startsWith('birthday:'),
  );
  if (!enabled) {
    if (!retryStateAvailable) {
      throwNotificationFailures(failures);
      return;
    }

    const nativeBirthday = getNativeBirthdayModule();
    if (nativeBirthday) {
      try {
        await nativeBirthday.syncBirthdaySchedules([]);
      } catch (cause) {
        recordNotificationFailure(failures, 'birthday_schedule_cancel', 'all', cause);
      }
    }
    for (const notification of existing) {
      await cancelScheduledNotification(notification.identifier, 'schedule_cancel', failures);
    }
    throwNotificationFailures(failures);
    return;
  }

  if (!retryStateAvailable) {
    throwNotificationFailures(failures);
    return;
  }

  const nativeBirthday = getNativeBirthdayModule();
  if (
    nativeBirthday &&
    canSyncVault() &&
    (birthdayReminders !== null || !birthdayNotificationsEnabled)
  ) {
    const records =
      birthdayNotificationsEnabled && birthdayReminders !== null
        ? nativeBirthdayRecords(birthdayReminders, time)
        : [];
    const nativeBirthdaySignature = JSON.stringify({ time, records });
    const nativeBirthdayOpKey = 'native_birthday_sync';
    if (canAttemptOperation(retryRecords, nativeBirthdayOpKey, nativeBirthdaySignature)) {
      try {
        await nativeBirthday.syncBirthdaySchedules(records);
        await clearOperationFailure(db, retryRecords, nativeBirthdayOpKey);
      } catch (cause) {
        await recordOperationFailure(
          db,
          retryRecords,
          nativeBirthdayOpKey,
          nativeBirthdaySignature,
          cause,
        );
        recordNotificationFailure(failures, 'birthday_schedule_sync', 'all', cause);
      }
    }
  }

  if (expoListFailed) {
    throwNotificationFailures(failures);
    return;
  }

  await ensureAndroidNotificationChannels(failures);
  const today = toLocalDateString();
  const now = new Date();
  let deliveredCatchUpKeys = new Set<string>();
  try {
    deliveredCatchUpKeys = await getDeliveredCatchUpKeys(db, today);
  } catch (cause) {
    recordNotificationFailure(failures, 'catchup_state_read', today, cause);
  }
  const plans = buildReminderWindowSchedules({
    loans,
    repayments,
    recurring,
    categoryNames,
    rdReminders,
    mfReminders,
    emiReminders,
    creditCardBillReminders,
    time,
    today,
    now,
    includeSameDayCatchUp: true,
  }).filter((plan) => !failedFinanceTypes.has(plan.type));
  const planned = new Map(plans.map((plan) => [notificationKey(plan.type, plan.key), plan]));
  const scheduledByPlan = new Map<string, Notifications.NotificationRequest>();
  for (const notification of existingFinance) {
    const data = notification.content.data;
    const type = typeof data?.reminderType === 'string' ? data.reminderType : null;
    if (type && failedFinanceTypes.has(type as ReminderWindowSchedule['type'])) {
      continue;
    }
    const date = typeof data?.reminderWindowKey === 'string' ? data.reminderWindowKey : null;
    const key = type && date ? notificationKey(type, date) : null;
    const plan = key ? planned.get(key) : undefined;
    if (!plan || !key || scheduledByPlan.has(key)) {
      const cancelled = await cancelScheduledNotification(
        notification.identifier,
        'finance_schedule_cancel',
        failures,
      );
      if (!cancelled && plan && key && !scheduledByPlan.has(key)) {
        scheduledByPlan.set(key, notification);
      }
      continue;
    }
    const reminderIds = planReminderIds(plan);
    const signature = financePlanSignature(plan, loans, recurring, time);
    if (
      data?.time !== time ||
      data?.reminderIds !== reminderIds ||
      data?.planKey !== key ||
      data?.planSignature !== signature
    ) {
      const cancelled = await cancelScheduledNotification(
        notification.identifier,
        'finance_schedule_cancel',
        failures,
      );
      if (!cancelled) scheduledByPlan.set(key, notification);
      continue;
    }
    scheduledByPlan.set(key, notification);
  }

  for (const plan of plans) {
    const key = notificationKey(plan.type, plan.key);
    if (scheduledByPlan.has(key)) continue;
    const isCatchUp = Boolean(plan.isCatchUp);
    if (deliveredCatchUpKeys.has(catchUpKey(today, key))) continue;
    const content = financeNotificationContent(plan, loans, recurring);
    const signature = financePlanSignature(plan, loans, recurring, time);
    const opKey = `finance:${key}`;
    if (!canAttemptOperation(retryRecords, opKey, signature)) continue;
    const triggerDate = isCatchUp ? new Date(Date.now() + CATCH_UP_DELAY_MS) : plan.triggerDate;

    try {
      await Notifications.scheduleNotificationAsync({
        content: {
          ...content,
          data: {
            reminderType: plan.type,
            planKey: key,
            planSignature: signature,
            reminderWindowKey: plan.key,
            reminderIds: planReminderIds(plan),
            ...(plan.type === 'loan_emi' && plan.loanEmiIds.length === 1
              ? { loanId: plan.loanEmiIds[0], emiKind: plan.loanEmiKinds[0] }
              : {}),
            ...(plan.type === 'rd_instalment' && plan.rdIds.length === 1
              ? { rdId: plan.rdIds[0] }
              : {}),
            ...(plan.type === 'mf_sip' && plan.mfIds.length === 1 ? { mfId: plan.mfIds[0] } : {}),
            ...(plan.type === 'credit_card_bill_advance' || plan.type === 'credit_card_bill_due'
              ? {
                  accountId: plan.creditCardAccountIds[0],
                  dueDate: plan.creditCardDueDates[0],
                }
              : {}),
            time,
          },
        },
        trigger: {
          type: Notifications.SchedulableTriggerInputTypes.DATE,
          date: triggerDate,
          ...(Platform.OS === 'android'
            ? {
                channelId:
                  plan.type === 'credit_card_bill_advance' || plan.type === 'credit_card_bill_due'
                    ? CREDIT_CARD_CHANNEL_ID
                    : CHANNEL_ID,
              }
            : {}),
        },
      });
      await clearOperationFailure(db, retryRecords, opKey);
      if (isCatchUp) {
        await markCatchUpScheduled(db, today, key);
        deliveredCatchUpKeys.add(catchUpKey(today, key));
      }
    } catch (cause) {
      await recordOperationFailure(db, retryRecords, opKey, signature, cause);
      recordNotificationFailure(failures, 'finance_schedule', key, cause);
    }
  }

  if (!birthdayNotificationsEnabled && canSyncVault()) {
    for (const notification of existingBirthdayNotifications) {
      if (!canSyncVault()) break;
      await cancelScheduledNotification(
        notification.identifier,
        'birthday_schedule_cancel',
        failures,
      );
    }
  }

  if (birthdayReminders !== null && nativeBirthday && canSyncVault()) {
    for (const notification of existingBirthdayNotifications) {
      if (!canSyncVault()) break;
      await cancelScheduledNotification(
        notification.identifier,
        'birthday_schedule_cancel',
        failures,
      );
    }
  } else if (birthdayReminders !== null && !nativeBirthday && canSyncVault()) {
    const birthdayPlans = buildBirthdayReminderSchedules({
      birthdays: birthdayReminders,
      time,
      today,
      now,
      globalEnabled: enabled,
      birthdayNotificationsEnabled,
      includeSameDayCatchUp: true,
    });

    const plannedBirthdays = new Map(birthdayPlans.map((plan) => [plan.key, plan]));
    const scheduledBirthdayByKey = new Map<string, Notifications.NotificationRequest>();

    for (const notification of existingBirthdayNotifications) {
      if (!canSyncVault()) break;
      const data = notification.content.data;
      const key =
        typeof data?.reminderWindowKey === 'string'
          ? data.reminderWindowKey
          : notification.identifier.startsWith('birthday:')
            ? notification.identifier.slice('birthday:'.length)
            : null;
      const plan = key ? plannedBirthdays.get(key) : undefined;
      if (!plan || !key || scheduledBirthdayByKey.has(key)) {
        const cancelled = await cancelScheduledNotification(
          notification.identifier,
          'birthday_schedule_cancel',
          failures,
        );
        if (!cancelled && plan && key && !scheduledBirthdayByKey.has(key)) {
          scheduledBirthdayByKey.set(key, notification);
        }
        continue;
      }
      const signature = JSON.stringify({
        planKey: plan.key,
        kind: plan.kind,
        birthdayId: plan.birthdayId,
        name: plan.name,
        birthdayDate: plan.birthdayDate,
        reminderDate: plan.reminderDate,
        time,
        triggerAt: plan.triggerDate.toISOString(),
      });
      if (data?.time !== time || data?.planSignature !== signature) {
        const cancelled = await cancelScheduledNotification(
          notification.identifier,
          'birthday_schedule_cancel',
          failures,
        );
        if (!cancelled) scheduledBirthdayByKey.set(key, notification);
        continue;
      }
      scheduledBirthdayByKey.set(key, notification);
    }

    for (const plan of birthdayPlans) {
      if (!canSyncVault()) break;
      if (scheduledBirthdayByKey.has(plan.key)) continue;
      const isCatchUp = Boolean(plan.isCatchUp);
      if (deliveredCatchUpKeys.has(catchUpKey(today, `birthday:${plan.key}`))) {
        continue;
      }
      const triggerDate = isCatchUp ? new Date(Date.now() + CATCH_UP_DELAY_MS) : plan.triggerDate;
      const signature = JSON.stringify({
        planKey: plan.key,
        kind: plan.kind,
        birthdayId: plan.birthdayId,
        name: plan.name,
        birthdayDate: plan.birthdayDate,
        reminderDate: plan.reminderDate,
        time,
        triggerAt: plan.triggerDate.toISOString(),
      });
      const opKey = `birthday:${plan.key}`;
      if (!canAttemptOperation(retryRecords, opKey, signature)) continue;
      try {
        await Notifications.scheduleNotificationAsync({
          content: {
            title: plan.kind === 'birthday_day' ? 'Birthday today' : 'Birthday reminder',
            body:
              plan.kind === 'birthday_day'
                ? `Today is ${plan.name}'s birthday!`
                : plan.daysBefore === 1
                  ? `Tomorrow is ${plan.name}'s birthday!`
                  : `${plan.name}'s birthday is in ${plan.daysBefore} days!`,
            data: {
              reminderType: 'birthday',
              birthdayId: plan.birthdayId,
              birthdayKind: plan.kind,
              planKey: plan.key,
              planSignature: signature,
              reminderWindowKey: plan.key,
              time,
            },
          },
          trigger: {
            type: Notifications.SchedulableTriggerInputTypes.DATE,
            date: triggerDate,
            ...(Platform.OS === 'android' ? { channelId: BIRTHDAY_CHANNEL_ID } : {}),
          },
        });
        await clearOperationFailure(db, retryRecords, opKey);
        if (isCatchUp) {
          await markCatchUpScheduled(db, today, `birthday:${plan.key}`);
          deliveredCatchUpKeys.add(catchUpKey(today, `birthday:${plan.key}`));
        }
      } catch (cause) {
        await recordOperationFailure(db, retryRecords, opKey, signature, cause);
        recordNotificationFailure(failures, 'birthday_schedule', plan.key, cause);
      }
    }
  }

  await reconcileVaultReminderNotifications(
    db,
    today,
    deliveredCatchUpKeys,
    retryRecords,
    existing,
    vaultReminders,
    true,
    canSyncVault,
    failures,
  );
  throwNotificationFailures(failures);
}
