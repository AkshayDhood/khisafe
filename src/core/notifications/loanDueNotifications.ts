import * as Notifications from 'expo-notifications';
import { AndroidImportance } from 'expo-notifications';
import { Platform } from 'react-native';
import { toLocalDateString } from '../../shared/utils/dates';
import { buildLoanDueSchedules, shouldScheduleLoanDueReminder } from '../../features/loans/services/loanDueReminders';
import type { Loan, LoanRepayment } from '../../shared/types/domain';
import type { DbClient } from '../database/adapter';

const CHANNEL_ID = 'loan-due-reminders';
const SETTING_PREFIX = 'loan_due_notified_';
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
  enabled: boolean,
  time: string,
): Promise<void> {
  const operation = syncQueue.then(() =>
    syncLoanDueNotificationsNow(db, loans, repayments, enabled, time),
  );
  syncQueue = operation.catch(() => undefined);
  return operation;
}

async function syncLoanDueNotificationsNow(
  db: DbClient,
  loans: Loan[],
  repayments: LoanRepayment[],
  enabled: boolean,
  time: string,
): Promise<void> {
  const scheduled = await Notifications.getAllScheduledNotificationsAsync();
  const existing = scheduled.filter(
    (notification) => typeof notification.content.data?.loanDueKey === 'string',
  );
  if (!enabled) {
    for (const notification of existing) {
      await Notifications.cancelScheduledNotificationAsync(notification.identifier);
    }
    await db.run('DELETE FROM app_settings WHERE key LIKE ?', [`${SETTING_PREFIX}%`]);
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
  const plans = buildLoanDueSchedules({
    loans,
    repayments,
    time,
    today: toLocalDateString(),
    now: new Date(),
  });
  const planned = new Map(plans.map((plan) => [plan.key, plan]));
  const scheduledByKey = new Map<string, Notifications.NotificationRequest>();
  for (const notification of existing) {
    const data = notification.content.data;
    const key = typeof data?.loanDueKey === 'string' ? data.loanDueKey : '';
    const plan = planned.get(key);
    if (!plan || data?.time !== time) {
      await Notifications.cancelScheduledNotificationAsync(notification.identifier);
      continue;
    }
    scheduledByKey.set(key, notification);
  }

  for (const plan of plans) {
    const settingKey = `${SETTING_PREFIX}${plan.key.replace(':', '_')}`;
    const marker = await db.get<{ value: string }>('SELECT value FROM app_settings WHERE key = ?', [
      settingKey,
    ]);
    if (
      !shouldScheduleLoanDueReminder(
        time,
        scheduledByKey.has(plan.key) ? time : null,
        marker?.value ?? null,
      )
    )
      continue;
    await Notifications.scheduleNotificationAsync({
      content: {
        title: 'Loan due today',
        body: `A ${loans.find((loan) => loan.id === plan.loanId)?.direction === 'lent' ? 'given' : 'taken'} loan is due today.`,
        data: { loanDueKey: plan.key, time },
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
      [settingKey, time],
    );
  }
}
