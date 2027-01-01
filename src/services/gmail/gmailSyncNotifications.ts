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

export async function notifyGmailSyncCompleted(
  db: DbClient,
  _attemptKey: string,
  insertedCount: number,
  options?: {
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
    const isPartial = Boolean(options?.partial);
    const checkedMessages = options?.checkedMessages ?? 0;
    const failedParseCount = options?.failedParseCount ?? options?.attentionCount ?? 0;
    const parts: string[] = [];

    if (checkedMessages > 0) {
      parts.push(`${checkedMessages} checked`);
    }
    if (insertedCount > 0) {
      parts.push(`${insertedCount} detected`);
    } else {
      parts.push('0 new transactions');
    }
    if (failedParseCount > 0) {
      parts.push(`${failedParseCount} failed to parse`);
    }

    await replaceGmailNotification({
      title: isPartial ? 'Gmail sync partially successful' : 'Gmail sync successful',
      body: parts.join(' · '),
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

    const isPartial = Boolean(options?.partial);
    const parts: string[] = [];

    if (isPartial) {
      if (typeof options?.checkedMessages === 'number' && options.checkedMessages > 0) {
        parts.push(`${options.checkedMessages} checked`);
      }
      if (typeof options?.insertedCount === 'number' && options.insertedCount > 0) {
        parts.push(`${options.insertedCount} detected`);
      }
      if (typeof options?.failedMessages === 'number' && options.failedMessages > 0) {
        parts.push(`${options.failedMessages} failed to parse`);
      }
      if (parts.length === 0) {
        parts.push('Some bank emails could not be processed.');
      }
      await replaceGmailNotification({
        title: 'Gmail sync partially successful',
        body: parts.join(' · '),
        sticky: false,
        autoDismiss: false,
      });
      return;
    }

    const trimmedReason = options?.reason?.trim();
    const reasonText = trimmedReason
      ? `Reason: ${/[.!?]$/.test(trimmedReason) ? trimmedReason : `${trimmedReason}.`}`
      : options?.networkRetriesExhausted
        ? 'Reason: network unavailable after 3 attempts.'
        : 'Reason: sync failed after 3 attempts.';
    await replaceGmailNotification({
      title: 'Gmail sync failed',
      body: `${reasonText} Will try again on the next scheduled cycle.`,
      sticky: false,
      autoDismiss: false,
    });
  } catch {
    // Ignore failure notification failures.
  }
}
