import * as Notifications from 'expo-notifications';
import { AndroidImportance, AndroidNotificationVisibility } from 'expo-notifications';
import { Platform } from 'react-native';
import type { DbClient } from '../../core/database/connection/adapter';

const CHANNEL_ID = 'gmail-sync-status';
/**
 * Single stable notification identifier used across every Gmail sync stage
 * (start, retries 2/3 & 3/3, and final outcome) so notifications replace in
 * place and never accumulate.
 */
export const GMAIL_SYNC_NOTIFICATION_ID = 'khisafe-gmail-sync-status';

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
): Promise<void> {
  await Notifications.scheduleNotificationAsync({
    identifier: GMAIL_SYNC_NOTIFICATION_ID,
    content: {
      ...content,
      data: { type: 'gmail_sync_status' },
    },
    trigger: Platform.OS === 'android' ? { channelId: CHANNEL_ID } : null,
  });
}

export async function dismissGmailSyncNotification(): Promise<void> {
  try {
    await Notifications.dismissNotificationAsync(GMAIL_SYNC_NOTIFICATION_ID);
  } catch {
    // Ignore dismissal failures when notification is already cleared.
  }
}

export async function notifyGmailSyncStarted(
  db: DbClient,
  attempt: number = 1,
  maxAttempts: number = 3,
): Promise<void> {
  try {
    if (!(await canPostGmailNotification(db))) return;
    await ensureGmailNotificationChannel();
    const isRetry = attempt > 1;
    await replaceGmailNotification({
      title: isRetry
        ? `Gmail sync running (retry ${attempt}/${maxAttempts})`
        : 'Gmail sync running',
      body: isRetry
        ? `Retrying Gmail bank-transaction sync (attempt ${attempt} of ${maxAttempts})…`
        : 'Checking bank transaction emails…',
      sticky: true,
      autoDismiss: false,
    });
  } catch {
    // Ignore notification update failures.
  }
}

function formatNewTransactionsMessage(insertedCount: number): string {
  const count = Number.isFinite(insertedCount) && insertedCount > 0 ? Math.floor(insertedCount) : 0;
  return count === 1 ? '1 new transaction' : `${count} new transactions`;
}

export async function notifyGmailSyncCompleted(
  db: DbClient,
  _attemptKey: string,
  insertedCount: number,
  _options?: {
    checkedMessages?: number;
    duplicateCount?: number;
    attentionCount?: number;
    failedParseCount?: number;
    partial?: boolean;
  },
): Promise<void> {
  try {
    if (!(await canPostGmailNotification(db))) return;
    await ensureGmailNotificationChannel();
    await replaceGmailNotification({
      title: 'Gmail sync completed',
      body: formatNewTransactionsMessage(insertedCount),
      sticky: false,
      autoDismiss: false,
    });
  } catch {
    // Ignore completed notification failures.
  }
}

export async function notifyGmailSyncFailure(
  db: DbClient,
  _attemptKey: string,
  options?: {
    partial?: boolean;
    checkedMessages?: number;
    insertedCount?: number;
    failedMessages?: number;
    reason?: string | null;
    networkRetriesExhausted?: boolean;
  },
): Promise<void> {
  try {
    if (!(await canPostGmailNotification(db))) return;
    await ensureGmailNotificationChannel();

    if (options?.partial) {
      await replaceGmailNotification({
        title: 'Gmail sync completed',
        body: formatNewTransactionsMessage(options.insertedCount ?? 0),
        sticky: false,
        autoDismiss: false,
      });
      return;
    }

    await replaceGmailNotification({
      title: 'Gmail sync could not complete',
      body: 'Check Transaction Settings for details.',
      sticky: false,
      autoDismiss: false,
    });
  } catch {
    // Ignore failure notification failures.
  }
}
