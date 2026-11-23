import * as Notifications from 'expo-notifications';
import { AndroidImportance } from 'expo-notifications';
import { Platform } from 'react-native';
import { toLocalDateString } from '../../shared/utils/dates';
import { buildReminderWindowSchedules, type ReminderWindowSchedule } from './notificationReminders';
import type { RecurringDepositReminder } from '../../features/investments/services/recurringDeposits';
import type {
  MutualFundReminder,
  Loan,
  LoanRepayment,
  RecurringTransaction,
} from '../../shared/types/domain';
import type { DbClient } from '../database/connection/adapter';

const CHANNEL_ID = 'loan-due-reminders';
const SETTING_PREFIX = 'loan_due_notified_';
const WINDOW_SETTING_PREFIX = 'reminder_window_notified_';
const TYPE_SETTING_PREFIX = 'reminder_notification_notified_';
let syncQueue: Promise<void> = Promise.resolve();

function planReminderIds(plan: ReminderWindowSchedule): string {
  const base = `${plan.loanIds.join(',')}|${plan.recurringIds.join(',')}`;
  const withRd = plan.rdIds.length ? `${base}|${plan.rdIds.join(',')}` : base;
  return plan.mfIds.length ? `${withRd}|${plan.mfIds.join(',')}` : withRd;
}

export async function requestNotificationPermission(): Promise<boolean> {
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
      name: 'Loan due reminders',
      description: 'Reminders on the due date of active loans',
      importance: AndroidImportance.DEFAULT,
    });
  }
  const current = await Notifications.getPermissionsAsync();
  const permission =
    current.status === 'granted' ? current : await Notifications.requestPermissionsAsync();
  return permission.status === 'granted';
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
): Promise<void> {
  const scheduled = await Notifications.getAllScheduledNotificationsAsync();
  const existing = scheduled.filter(
    (notification) =>
      typeof notification.content.data?.loanDueKey === 'string' ||
      typeof notification.content.data?.recurringId === 'string' ||
      typeof notification.content.data?.reminderWindowKey === 'string' ||
      typeof notification.content.data?.reminderType === 'string',
  );
  if (!enabled) {
    for (const notification of existing) {
      await Notifications.cancelScheduledNotificationAsync(notification.identifier);
    }
    await db.run('DELETE FROM app_settings WHERE key LIKE ? OR key LIKE ? OR key LIKE ?', [
      `${SETTING_PREFIX}%`,
      `${WINDOW_SETTING_PREFIX}%`,
      `${TYPE_SETTING_PREFIX}%`,
    ]);
    return;
  }

  const permission = await Notifications.getPermissionsAsync();
  if (permission.status !== 'granted') {
    throw new Error('Allow notifications in device settings to receive reminders');
  }

  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
      name: 'Loan due reminders',
      description: 'Reminders on the due date of active loans',
      importance: AndroidImportance.DEFAULT,
    });
  }
  const plans = buildReminderWindowSchedules({
    loans,
    repayments,
    recurring,
    categoryNames,
    rdReminders,
    mfReminders,
    time,
    today: toLocalDateString(),
    now: new Date(),
  });
  const planKey = (type: string, date: string) => `${type}:${date}`;
  const planned = new Map(plans.map((plan) => [planKey(plan.type, plan.key), plan]));
  const scheduledByPlan = new Map<string, Notifications.NotificationRequest>();
  const reschedulePlans = new Set<string>();
  for (const notification of existing) {
    const data = notification.content.data;
    const type = typeof data?.reminderType === 'string' ? data.reminderType : null;
    const date = typeof data?.reminderWindowKey === 'string' ? data.reminderWindowKey : null;
    const key = type && date ? planKey(type, date) : null;
    const plan = key ? planned.get(key) : undefined;
    if (!plan || !key || scheduledByPlan.has(key)) {
      await Notifications.cancelScheduledNotificationAsync(notification.identifier);
      continue;
    }
    const reminderIds = planReminderIds(plan);
    if (data?.time !== time || data?.reminderIds !== reminderIds) {
      await Notifications.cancelScheduledNotificationAsync(notification.identifier);
      reschedulePlans.add(key);
      continue;
    }
    scheduledByPlan.set(key, notification);
  }

  for (const plan of plans) {
    const key = planKey(plan.type, plan.key);
    if (scheduledByPlan.has(key)) continue;
    let alreadyNotified = false;
    if (!reschedulePlans.has(key)) {
      const marker = await db.get<{ value: string }>(
        'SELECT value FROM app_settings WHERE key = ?',
        [`${TYPE_SETTING_PREFIX}${key}`],
      );
      alreadyNotified = marker?.value === time;
    }
    if (alreadyNotified) continue;

    const singleRecurring = plan.type === 'recurring_reminder' && plan.recurringIds.length === 1;
    const content =
      plan.type === 'loan_due'
        ? {
            title: 'Loan due reminder',
            body:
              plan.loanIds.length === 1
                ? `A ${loans.find((loan) => loan.id === plan.loanIds[0])?.direction === 'lent' ? 'given' : 'taken'} loan is due.`
                : `${plan.loanIds.length} loans are due.`,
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

    await Notifications.scheduleNotificationAsync({
      content: {
        ...content,
        data: {
          reminderType: plan.type,
          reminderWindowKey: plan.key,
          reminderIds: planReminderIds(plan),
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
    await db.run(
      `INSERT INTO app_settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      [`${TYPE_SETTING_PREFIX}${key}`, time],
    );
  }

  await db.run('DELETE FROM app_settings WHERE key LIKE ? OR key LIKE ?', [
    `${WINDOW_SETTING_PREFIX}%`,
    `${SETTING_PREFIX}%`,
  ]);
}
