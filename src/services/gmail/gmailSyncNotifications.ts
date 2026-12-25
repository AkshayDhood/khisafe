import * as SecureStore from 'expo-secure-store';
import * as Notifications from 'expo-notifications';
import { AndroidImportance, AndroidNotificationVisibility } from 'expo-notifications';
import { Platform } from 'react-native';
import type { DbClient } from '../../core/database/connection/adapter';

const CHANNEL_ID = 'gmail-sync-status';
const NOTIFICATION_ID_KEY = 'google_gmail_failure_notification_id';
const NOTIFICATION_ATTEMPT_KEY = 'google_gmail_failure_notification_key';

export async function notifyGmailSyncFailure(db: DbClient, attemptKey: string): Promise<void> {
  try {
    const setting = await db.get<{ value: string }>(
      "SELECT value FROM app_settings WHERE key = 'notifications_enabled'",
    );
    if (setting?.value !== '1') return;

    const permission = await Notifications.getPermissionsAsync();
    if (!permission.granted) return;

    const previousAttemptKey = await SecureStore.getItemAsync(NOTIFICATION_ATTEMPT_KEY);
    if (previousAttemptKey === attemptKey) return;

    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
        name: 'Gmail sync alerts',
        importance: AndroidImportance.DEFAULT,
        lockscreenVisibility: AndroidNotificationVisibility.PRIVATE,
      });
    }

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
        title: 'Gmail Sync Failed',
        body: 'Gmail transaction sync failed. Check your internet connection or Google connection in Settings.',
        data: { type: 'gmail_sync_status' },
        ...(Platform.OS === 'android' ? { channelId: CHANNEL_ID } : {}),
      },
      trigger: null,
    });
    await SecureStore.setItemAsync(NOTIFICATION_ID_KEY, notificationId);
    await SecureStore.setItemAsync(NOTIFICATION_ATTEMPT_KEY, attemptKey);
  } catch {
    console.warn('[gmail-sync] failure_notification_failed');
  }
}
