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
  LoanEmiReminder,
  MutualFundReminder,
  Loan,
  LoanRepayment,
  RecurringTransaction,
} from '../../shared/types/domain';
import type { DbClient } from '../database/connection/adapter';

const CHANNEL_ID = 'loan-due-reminders';
const BIRTHDAY_CHANNEL_ID = 'birthday-reminders';
const VAULT_REMINDER_CHANNEL_ID = 'vault-reminders';
const LEGACY_RUNTIME_PREFIXES = [
  'loan_due_notified_',
  'reminder_window_notified_',
  'reminder_notification_notified_',
  'birthday_notified_',
];
let syncQueue: Promise<void> = Promise.resolve();

export class LegacyNotificationCleanupError extends Error {}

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
    const birthdayDayEnabled =
      birthday.birthdayDayEnabled === true ||
      (birthday.birthdayDayEnabled === undefined &&
        birthday.reminderEnabled &&
        birthday.reminderDaysBefore === 0);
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
  return plan.mfIds.length ? `${withRd}|${[...plan.mfIds].sort().join(',')}` : withRd;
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
            plan.loanEmiKinds[0] === 'advance'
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
    time,
    triggerAt: plan.triggerDate.toISOString(),
    ...content,
  });
}

async function clearLegacyRuntimeMarkers(db: DbClient): Promise<void> {
  await db.run(
    `DELETE FROM app_settings WHERE ${LEGACY_RUNTIME_PREFIXES.map(() => 'key LIKE ?').join(
      ' OR ',
    )}`,
    LEGACY_RUNTIME_PREFIXES.map((prefix) => `${prefix}%`),
  );
}

export async function requestNotificationPermission(): Promise<boolean> {
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
      name: 'Loan due reminders',
      description: 'Reminders on the due date of active loans',
      importance: AndroidImportance.DEFAULT,
    });
    await Notifications.setNotificationChannelAsync(BIRTHDAY_CHANNEL_ID, {
      name: 'Birthday reminders',
      description: 'Reminders for upcoming birthdays',
      importance: AndroidImportance.DEFAULT,
    });
    await Notifications.setNotificationChannelAsync(VAULT_REMINDER_CHANNEL_ID, {
      name: 'Vault reminders',
      description: 'Private one-time Vault reminders',
      importance: AndroidImportance.DEFAULT,
      lockscreenVisibility: AndroidNotificationVisibility.PUBLIC,
    });
  }
  const current = await Notifications.getPermissionsAsync();
  const permission =
    current.status === 'granted' ? current : await Notifications.requestPermissionsAsync();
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

async function removeGenericSchedules(
  scheduled: Notifications.NotificationRequest[],
): Promise<boolean> {
  let removed = false;
  for (const notification of scheduled) {
    const data = notification.content.data;
    if (data?.reminderType !== 'vault_reminder' && data?.reminderType !== 'birthday') continue;
    if (
      data.privacyVersion !== 2 &&
      notification.content.body !== 'Open your Vault to view this reminder.' &&
      notification.content.body !== 'Open your Vault to view this birthday reminder.'
    )
      continue;
    try {
      await Notifications.cancelScheduledNotificationAsync(notification.identifier);
      removed = true;
    } catch {
      throw new LegacyNotificationCleanupError('Could not remove generic reminder schedules');
    }
  }
  return removed;
}

export function removeLegacyGenericNotifications(): Promise<void> {
  const operation = syncQueue.then(async () => {
    const scheduled = await Notifications.getAllScheduledNotificationsAsync();
    await removeGenericSchedules(scheduled);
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
  existing: Notifications.NotificationRequest[],
  input: VaultReminderSyncInput,
  canSchedule: boolean,
  isVaultContentCurrent: () => boolean,
): Promise<void> {
  if (!isVaultContentCurrent()) return;
  const reconciliation = normalizeVaultReminderReconciliation(input);
  if (reconciliation.status === 'unavailable') return;

  const plans = buildVaultReminderSchedules({
    reminders: reconciliation.reminders,
    now: new Date(),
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
      await Notifications.cancelScheduledNotificationAsync(notification.identifier);
      continue;
    }

    if (
      data?.planSignature !== vaultReminderPlanSignature(plan) ||
      notification.content.title !== plan.title ||
      notification.content.body !==
        formatVaultReminderMessage(plan.title, plan.kind, plan.daysUntilDue)
    ) {
      await Notifications.cancelScheduledNotificationAsync(notification.identifier);
      continue;
    }
    retained.set(key, notification);
  }

  if (!canSchedule) return;
  for (const plan of plans) {
    if (!isVaultContentCurrent()) return;
    if (retained.has(plan.key)) continue;
    await Notifications.scheduleNotificationAsync({
      content: {
        title: plan.title,
        body: formatVaultReminderMessage(plan.title, plan.kind, plan.daysUntilDue),
        data: {
          reminderType: 'vault_reminder',
          reminderId: plan.reminderId,
          planKey: plan.key,
          planSignature: vaultReminderPlanSignature(plan),
        },
        ...(Platform.OS === 'android' ? { channelId: VAULT_REMINDER_CHANNEL_ID } : {}),
      },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: plan.triggerDate },
    });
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
): Promise<void> {
  let scheduled = await Notifications.getAllScheduledNotificationsAsync();
  let cleanupError: unknown = null;
  let removed = false;
  try {
    removed = await removeGenericSchedules(scheduled);
  } catch (cause) {
    cleanupError = cause;
    removed = true;
  }
  if (removed) {
    scheduled = await Notifications.getAllScheduledNotificationsAsync();
  }
  const canSyncVault = () => !cleanupError && isVaultContentCurrent();
  const existing = scheduled.filter(
    (notification) =>
      typeof notification.content.data?.loanDueKey === 'string' ||
      typeof notification.content.data?.recurringId === 'string' ||
      typeof notification.content.data?.reminderWindowKey === 'string' ||
      typeof notification.content.data?.reminderType === 'string' ||
      notification.identifier.startsWith('birthday:'),
  );
  if (!enabled) {
    const nativeBirthday = getNativeBirthdayModule();
    if (nativeBirthday) {
      await nativeBirthday.syncBirthdaySchedules([]);
    }
    for (const notification of existing) {
      await Notifications.cancelScheduledNotificationAsync(notification.identifier);
    }
    await clearLegacyRuntimeMarkers(db);
    if (cleanupError) throw cleanupError;
    return;
  }

  const nativeBirthday = getNativeBirthdayModule();
  if (
    nativeBirthday &&
    canSyncVault() &&
    (birthdayReminders !== null || !birthdayNotificationsEnabled)
  ) {
    await nativeBirthday.syncBirthdaySchedules(
      birthdayNotificationsEnabled && birthdayReminders !== null
        ? nativeBirthdayRecords(birthdayReminders, time)
        : [],
    );
  }

  const permission = await Notifications.getPermissionsAsync();
  if (permission.status !== 'granted') {
    await reconcileVaultReminderNotifications(existing, vaultReminders, false, canSyncVault);
    await clearLegacyRuntimeMarkers(db);
    throw new Error('Allow notifications in device settings to receive reminders');
  }

  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
      name: 'Loan due reminders',
      description: 'Reminders on the due date of active loans',
      importance: AndroidImportance.DEFAULT,
    });
    await Notifications.setNotificationChannelAsync(BIRTHDAY_CHANNEL_ID, {
      name: 'Birthday reminders',
      description: 'Reminders for upcoming birthdays',
      importance: AndroidImportance.DEFAULT,
    });
    await Notifications.setNotificationChannelAsync(VAULT_REMINDER_CHANNEL_ID, {
      name: 'Vault reminders',
      description: 'Private one-time Vault reminders',
      importance: AndroidImportance.DEFAULT,
      lockscreenVisibility: AndroidNotificationVisibility.PUBLIC,
    });
  }
  const plans = buildReminderWindowSchedules({
    loans,
    repayments,
    recurring,
    categoryNames,
    rdReminders,
    mfReminders,
    emiReminders,
    time,
    today: toLocalDateString(),
    now: new Date(),
  });
  const planned = new Map(plans.map((plan) => [notificationKey(plan.type, plan.key), plan]));
  const scheduledByPlan = new Map<string, Notifications.NotificationRequest>();
  const existingFinance = existing.filter(
    (n) =>
      n.content.data?.reminderType !== 'birthday' &&
      n.content.data?.reminderType !== 'vault_reminder' &&
      !n.identifier.startsWith('birthday:'),
  );
  for (const notification of existingFinance) {
    const data = notification.content.data;
    const type = typeof data?.reminderType === 'string' ? data.reminderType : null;
    const date = typeof data?.reminderWindowKey === 'string' ? data.reminderWindowKey : null;
    const key = type && date ? notificationKey(type, date) : null;
    const plan = key ? planned.get(key) : undefined;
    if (!plan || !key || scheduledByPlan.has(key)) {
      await Notifications.cancelScheduledNotificationAsync(notification.identifier);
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
      await Notifications.cancelScheduledNotificationAsync(notification.identifier);
      continue;
    }
    scheduledByPlan.set(key, notification);
  }

  for (const plan of plans) {
    const key = notificationKey(plan.type, plan.key);
    if (scheduledByPlan.has(key)) continue;
    const content = financeNotificationContent(plan, loans, recurring);
    const signature = financePlanSignature(plan, loans, recurring, time);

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
          time,
        },
        ...(Platform.OS === 'android' ? { channelId: CHANNEL_ID } : {}),
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DATE,
        date: plan.triggerDate,
      },
    });
  }

  const existingBirthdayNotifications = existing.filter(
    (n) => n.content.data?.reminderType === 'birthday' || n.identifier.startsWith('birthday:'),
  );

  if (!birthdayNotificationsEnabled && canSyncVault()) {
    for (const notification of existingBirthdayNotifications) {
      if (!canSyncVault()) break;
      await Notifications.cancelScheduledNotificationAsync(notification.identifier);
    }
    await clearLegacyRuntimeMarkers(db);
  }

  if (birthdayReminders !== null && nativeBirthday && canSyncVault()) {
    for (const notification of existingBirthdayNotifications) {
      if (!canSyncVault()) break;
      await Notifications.cancelScheduledNotificationAsync(notification.identifier);
    }
    await clearLegacyRuntimeMarkers(db);
  } else if (birthdayReminders !== null && !nativeBirthday && canSyncVault()) {
    const birthdayPlans = buildBirthdayReminderSchedules({
      birthdays: birthdayReminders,
      time,
      today: toLocalDateString(),
      now: new Date(),
      globalEnabled: enabled,
      birthdayNotificationsEnabled,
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
        await Notifications.cancelScheduledNotificationAsync(notification.identifier);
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
        await Notifications.cancelScheduledNotificationAsync(notification.identifier);
        continue;
      }
      scheduledBirthdayByKey.set(key, notification);
    }

    for (const plan of birthdayPlans) {
      if (!canSyncVault()) break;
      if (scheduledBirthdayByKey.has(plan.key)) continue;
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
          ...(Platform.OS === 'android' ? { channelId: BIRTHDAY_CHANNEL_ID } : {}),
        },
        trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: plan.triggerDate },
      });
    }
  }

  await reconcileVaultReminderNotifications(existing, vaultReminders, true, canSyncVault);

  await clearLegacyRuntimeMarkers(db);
  if (cleanupError) throw cleanupError;
}
