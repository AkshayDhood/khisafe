import * as SecureStore from 'expo-secure-store';
import * as Notifications from 'expo-notifications';
import { AndroidImportance, AndroidNotificationVisibility } from 'expo-notifications';
import { Platform } from 'react-native';
import type { DbClient } from '../../core/database/connection/adapter';

const CHANNEL_ID = 'gmail-sync-status';
const NOTIFICATION_ID_KEY = 'google_gmail_failure_notification_id';
const NOTIFICATION_ATTEMPT_KEY = 'google_gmail_failure_notification_key';

async function canPostGmailNotification(db: DbClient): Promise<boolean> {
  const setting = await db.get<{ value: string }>(
    "SELECT value FROM app_settings WHERE key = 'notifications_enabled'",
  );
  if (setting?.value !== '1') return false;
  const permission = await Notifications.getPermissionsAsync();
  return permission.granted;
}

async function ensureGmailNotificationChannel(): Promise<void> {
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
      name: 'Gmail sync alerts',
      importance: AndroidImportance.DEFAULT,
      lockscreenVisibility: AndroidNotificationVisibility.PRIVATE,
    });
  }
}

async function replaceGmailNotification(
  content: Notifications.NotificationContentInput,
): Promise<string> {
  const previousId = await SecureStore.getItemAsync(NOTIFICATION_ID_KEY);
  if (previousId) {
    try {
      await Notifications.dismissNotificationAsync(previousId);
    } catch {
      // Ignore dismissal failures for already-cleared notifications.
    }
  }
  const notificationId = await Notifications.scheduleNotificationAsync({
    content: {
      ...content,
      data: { type: 'gmail_sync_status' },
      ...(Platform.OS === 'android' ? { channelId: CHANNEL_ID } : {}),
    },
    trigger: null,
  });
  await SecureStore.setItemAsync(NOTIFICATION_ID_KEY, notificationId);
  return notificationId;
}

export async function dismissGmailSyncNotification(): Promise<void> {
  try {
    const previousId = await SecureStore.getItemAsync(NOTIFICATION_ID_KEY);
    if (!previousId) return;
    try {
      await Notifications.dismissNotificationAsync(previousId);
    } catch {
      // Ignore dismissal failures for already-cleared notifications.
    }
    await SecureStore.deleteItemAsync(NOTIFICATION_ID_KEY);
  } catch {
    console.warn('[gmail-sync] notification_dismiss_failed');
  }
}

export async function notifyGmailSyncStarted(db: DbClient): Promise<void> {
  try {
    if (!(await canPostGmailNotification(db))) return;
    await ensureGmailNotificationChannel();
    await replaceGmailNotification({
      title: 'Khisafe – Gmail Sync',
      body: 'Syncing your bank transaction emails...',
      sticky: true,
      autoDismiss: false,
    });
  } catch {
    console.warn('[gmail-sync] started_notification_failed');
  }
}

export async function notifyGmailSyncCompleted(
  db: DbClient,
  attemptKey: string,
  insertedCount: number,
  options?: {
    duplicateCount?: number;
    attentionCount?: number;
  },
): Promise<void> {
  try {
    if (!(await canPostGmailNotification(db))) return;
    const previousAttemptKey = await SecureStore.getItemAsync(NOTIFICATION_ATTEMPT_KEY);
    if (previousAttemptKey === attemptKey) return;
    await ensureGmailNotificationChannel();
    const duplicateCount = options?.duplicateCount ?? 0;
    const attentionCount = options?.attentionCount ?? 0;
    const parts: string[] = [];
    if (insertedCount > 0) {
      parts.push(
        `${insertedCount} new transaction${insertedCount === 1 ? '' : 's'} found. Review in Pending Transactions.`,
      );
    } else {
      parts.push('No new transactions found.');
    }
    if (duplicateCount > 0) {
      parts.push(`${duplicateCount} duplicate${duplicateCount === 1 ? '' : 's'} skipped.`);
    }
    if (attentionCount > 0) {
      parts.push(`${attentionCount} email${attentionCount === 1 ? '' : 's'} need attention.`);
    }
    await replaceGmailNotification({
      title:
        attentionCount > 0 ? 'Gmail Sync Completed (Attention Needed)' : 'Gmail Sync Completed',
      body: parts.join(' '),
      sticky: false,
      autoDismiss: true,
    });
    await SecureStore.setItemAsync(NOTIFICATION_ATTEMPT_KEY, attemptKey);
  } catch {
    console.warn('[gmail-sync] completed_notification_failed');
  }
}

export async function notifyGmailSyncFailure(
  db: DbClient,
  attemptKey: string,
  options?: {
    partial?: boolean;
    failedMessages?: number;
    networkRetriesExhausted?: boolean;
  },
): Promise<void> {
  try {
    if (!(await canPostGmailNotification(db))) return;
    const previousAttemptKey = await SecureStore.getItemAsync(NOTIFICATION_ATTEMPT_KEY);
    if (previousAttemptKey === attemptKey) return;

    await ensureGmailNotificationChannel();

    const isPartial = Boolean(options?.partial);
    const failedCount = options?.failedMessages;
    let title: string;
    let body: string;
    if (isPartial) {
      title = 'Gmail Sync Partially Failed';
      body = `Some bank emails${typeof failedCount === 'number' && failedCount > 0 ? ` (${failedCount})` : ''} could not be fetched. Khisafe will retry them on the next sync.`;
    } else if (options?.networkRetriesExhausted) {
      title = 'Gmail Sync Unsuccessful';
      body = 'Unable to connect. Khisafe will try again during the next scheduled sync.';
    } else {
      title = 'Gmail Sync Unsuccessful';
      body =
        'Gmail sync could not be completed. Khisafe will try again during the next scheduled sync.';
    }

    await replaceGmailNotification({
      title,
      body,
      sticky: false,
      autoDismiss: true,
    });
    await SecureStore.setItemAsync(NOTIFICATION_ATTEMPT_KEY, attemptKey);
  } catch {
    console.warn('[gmail-sync] failure_notification_failed');
  }
}
