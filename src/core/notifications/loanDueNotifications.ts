import * as Notifications from 'expo-notifications';
import { AndroidImportance } from 'expo-notifications';
import { Platform } from 'react-native';
import { toLocalDateString } from '../../shared/utils/dates';
import { buildReminderWindowSchedules } from '../../features/loans/services/loanDueReminders';
import type { Loan, LoanRepayment, RecurringTransaction } from '../../shared/types/domain';
import type { DbClient } from '../database/adapter';

const CHANNEL_ID = 'loan-due-reminders';
const SETTING_PREFIX = 'loan_due_notified_';
const WINDOW_SETTING_PREFIX = 'reminder_window_notified_';
let syncQueue: Promise<void> = Promise.resolve();

export async function requestLoanDueNotificationPermission(): Promise<boolean> {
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

export function syncLoanDueNotifications(
  db: DbClient,
  loans: Loan[],
  repayments: LoanRepayment[],
  recurring: RecurringTransaction[],
  categoryNames: Map<string, string>,
  enabled: boolean,
  time: string,
): Promise<void> {
  const operation = syncQueue.then(() =>
    syncLoanDueNotificationsNow(db, loans, repayments, recurring, categoryNames, enabled, time),
  );
  syncQueue = operation.catch(() => undefined);
  return operation;
}

async function syncLoanDueNotificationsNow(
  db: DbClient,
  loans: Loan[],
  repayments: LoanRepayment[],
  recurring: RecurringTransaction[],
  categoryNames: Map<string, string>,
  enabled: boolean,
  time: string,
): Promise<void> {
  const scheduled = await Notifications.getAllScheduledNotificationsAsync();
  const existing = scheduled.filter(
    (notification) =>
      typeof notification.content.data?.loanDueKey === 'string' ||
      typeof notification.content.data?.recurringId === 'string' ||
      typeof notification.content.data?.reminderWindowKey === 'string',
  );
  if (!enabled) {
    for (const notification of existing) {
      await Notifications.cancelScheduledNotificationAsync(notification.identifier);
    }
    await db.run('DELETE FROM app_settings WHERE key LIKE ? OR key LIKE ?', [
      `${SETTING_PREFIX}%`,
      `${WINDOW_SETTING_PREFIX}%`,
    ]);
    return;
  }

  const permission = await Notifications.getPermissionsAsync();
  if (permission.status !== 'granted') {
    throw new Error('Allow notifications in device settings to receive loan due reminders');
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
    time,
    today: toLocalDateString(),
    now: new Date(),
  });
  const planned = new Map(plans.map((plan) => [plan.key, plan]));
  const scheduledByDate = new Map<string, Notifications.NotificationRequest>();
  const rescheduleDates = new Set<string>();
  for (const notification of existing) {
    const data = notification.content.data;
    const recurringId = typeof data?.recurringId === 'string' ? data.recurringId : null;
    const recurringItem = recurringId
      ? recurring.find((item) => item.id === recurringId && item.isActive)
      : undefined;
    const windowKey =
      typeof data?.reminderWindowKey === 'string'
        ? data.reminderWindowKey
        : typeof data?.loanDueKey === 'string'
          ? data.loanDueKey.slice(data.loanDueKey.lastIndexOf(':') + 1)
          : recurringItem
            ? recurringItem.nextDueDate < toLocalDateString()
              ? toLocalDateString()
              : recurringItem.nextDueDate
            : null;
    const plan = windowKey ? planned.get(windowKey) : undefined;
    if (!plan || scheduledByDate.has(plan.key)) {
      await Notifications.cancelScheduledNotificationAsync(notification.identifier);
      continue;
    }
    const legacyLoanKey = typeof data?.loanDueKey === 'string' ? data.loanDueKey : null;
    const loanId =
      legacyLoanKey === null ? null : legacyLoanKey.slice(0, legacyLoanKey.lastIndexOf(':'));
    const matchesExisting =
      data?.reminderWindowKey === plan.key &&
      data?.reminderIds === `${plan.loanIds.join(',')}|${plan.recurringIds.join(',')}`;
    const matchesLegacyLoan =
      loanId != null &&
      plan.loanIds.length === 1 &&
      plan.loanIds[0] === loanId &&
      plan.recurringIds.length === 0;
    if (data?.time !== time || (!matchesExisting && !matchesLegacyLoan)) {
      await Notifications.cancelScheduledNotificationAsync(notification.identifier);
      rescheduleDates.add(plan.key);
      continue;
    }
    scheduledByDate.set(plan.key, notification);
  }

  for (const plan of plans) {
    if (scheduledByDate.has(plan.key)) continue;
    let alreadyNotified = false;
    if (!rescheduleDates.has(plan.key)) {
      const marker = await db.get<{ value: string }>(
        'SELECT value FROM app_settings WHERE key = ?',
        [`${WINDOW_SETTING_PREFIX}${plan.key}`],
      );
      alreadyNotified = marker?.value === time;
      for (const loanId of plan.loanIds) {
        if (alreadyNotified) break;
        const legacyMarker = await db.get<{ value: string }>(
          'SELECT value FROM app_settings WHERE key = ?',
          [`${SETTING_PREFIX}${`${loanId}:${plan.key}`.replace(':', '_')}`],
        );
        alreadyNotified = legacyMarker?.value === time;
      }
    }
    if (alreadyNotified) continue;

    const loanCount = plan.loanIds.length;
    const recurringCount = plan.recurringIds.length;
    const singleLoan = loanCount === 1 && recurringCount === 0;
    const singleRecurring = loanCount === 0 && recurringCount === 1;
    const dueTiming = plan.key === toLocalDateString() ? 'today' : `on ${plan.key}`;
    const content = singleLoan
      ? {
          title: 'Loan due today',
          body: `A ${loans.find((loan) => loan.id === plan.loanIds[0])?.direction === 'lent' ? 'given' : 'taken'} loan is due today.`,
        }
      : singleRecurring
        ? {
            title:
              recurring.find((item) => item.id === plan.recurringIds[0])?.type === 'expense'
                ? 'Recurring expense reminder'
                : 'Recurring income reminder',
            body: `${plan.recurringCategoryNames[0]} · Review and confirm to record it.`,
          }
        : {
            title: 'Upcoming reminders',
            body:
              [
                loanCount ? `${loanCount} loan ${loanCount === 1 ? 'reminder' : 'reminders'}` : '',
                recurringCount
                  ? `${recurringCount} recurring ${recurringCount === 1 ? 'reminder' : 'reminders'}`
                  : '',
              ]
                .filter(Boolean)
                .join(' and ') +
              (loanCount + recurringCount === 1
                ? ` is due ${dueTiming}.`
                : ` are due ${dueTiming}.`),
          };

    await Notifications.scheduleNotificationAsync({
      content: {
        ...content,
        data: {
          reminderWindowKey: plan.key,
          reminderIds: `${plan.loanIds.join(',')}|${plan.recurringIds.join(',')}`,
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
      [`${WINDOW_SETTING_PREFIX}${plan.key}`, time],
    );
  }
}
