import * as Notifications from 'expo-notifications';
import { AndroidImportance } from 'expo-notifications';
import { Platform } from 'react-native';
import type { RecurringTransaction } from '../../shared/types/domain';

const CHANNEL_ID = 'expense-reminders';

export async function requestRecurringReminderPermission(): Promise<void> {
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
      name: 'Expense reminders',
      description: 'Reminders for recurring income and expenses',
      importance: AndroidImportance.DEFAULT,
    });
  }
  const current = await Notifications.getPermissionsAsync();
  const status =
    current.status === 'granted'
      ? current.status
      : (await Notifications.requestPermissionsAsync()).status;
  if (status !== 'granted') {
    throw new Error('Allow notifications to set a recurring reminder');
  }
}

export async function syncRecurringNotifications(
  recurring: RecurringTransaction[],
  categoryNames: Map<string, string>,
): Promise<void> {
  if (Platform.OS !== 'android') return;
  const permission = await Notifications.getPermissionsAsync();
  if (permission.status !== 'granted') return;

  const active = new Map(recurring.filter((item) => item.isActive).map((item) => [item.id, item]));
  const scheduled = await Notifications.getAllScheduledNotificationsAsync();
  const existing = new Map<string, Notifications.NotificationRequest>();
  for (const notification of scheduled) {
    const data = notification.content.data;
    const recurringId = typeof data?.recurringId === 'string' ? data.recurringId : null;
    if (!recurringId) continue;
    const item = active.get(recurringId);
    if (!item || data?.dueDate !== item.nextDueDate) {
      await Notifications.cancelScheduledNotificationAsync(notification.identifier);
      continue;
    }
    existing.set(recurringId, notification);
  }

  for (const item of active.values()) {
    if (existing.has(item.id)) continue;
    const due = new Date(`${item.nextDueDate}T09:00:00`);
    const triggerDate = due.getTime() <= Date.now() ? new Date(Date.now() + 60_000) : due;
    await Notifications.scheduleNotificationAsync({
      content: {
        title: item.type === 'expense' ? 'Recurring expense reminder' : 'Recurring income reminder',
        body: `${categoryNames.get(item.categoryId) ?? 'Transaction'} · Review and confirm to record it.`,
        data: { recurringId: item.id, dueDate: item.nextDueDate },
        ...(Platform.OS === 'android' ? { channelId: CHANNEL_ID } : {}),
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.DATE,
        date: triggerDate,
      },
    });
  }
}
