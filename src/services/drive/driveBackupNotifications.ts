import * as SecureStore from 'expo-secure-store';
import * as Notifications from 'expo-notifications';
import { AndroidImportance, AndroidNotificationVisibility } from 'expo-notifications';
import { Platform } from 'react-native';
import type { DbClient } from '../../core/database/connection/adapter';

const CHANNEL_ID = 'drive-backup-status';
const NOTIFICATION_ID_KEY = 'google_drive_notification_id';

export async function notifyDriveBackupStatus(
  db: DbClient,
  title: string,
  body: string,
): Promise<void> {
  try {
    const setting = await db.get<{ value: string }>(
      "SELECT value FROM app_settings WHERE key = 'notifications_enabled'",
    );
    if (setting?.value !== '1') return;

    const permission = await Notifications.getPermissionsAsync();
    if (!permission.granted) return;

    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
        name: 'Google Drive backup',
        importance: AndroidImportance.DEFAULT,
        lockscreenVisibility: AndroidNotificationVisibility.PRIVATE,
      });
    }

    const previousId = await SecureStore.getItemAsync(NOTIFICATION_ID_KEY);
    if (previousId) await Notifications.dismissNotificationAsync(previousId);

    const notificationId = await Notifications.scheduleNotificationAsync({
      content: {
        title,
        body,
        data: { type: 'drive_backup_status' },
        ...(Platform.OS === 'android' ? { channelId: CHANNEL_ID } : {}),
      },
      trigger: null,
    });
    await SecureStore.setItemAsync(NOTIFICATION_ID_KEY, notificationId);
  } catch {
    console.warn('[drive-backup] status_notification_failed');
  }
}

export async function notifyDriveBackupStarted(db: DbClient): Promise<void> {
  await notifyDriveBackupStatus(db, 'Khisafe Backup', 'Automatic Google Drive backup started.');
}

export async function notifyDriveBackupSucceeded(db: DbClient): Promise<void> {
  await notifyDriveBackupStatus(
    db,
    'Khisafe Backup',
    'Your automatic backup completed successfully.',
  );
}

export async function notifyDriveBackupFailedExhausted(db: DbClient): Promise<void> {
  await notifyDriveBackupStatus(
    db,
    'Khisafe Backup Failed',
    'Automatic backup failed after 3 retry attempts. The next attempt will be during the next monthly cycle.',
  );
}
