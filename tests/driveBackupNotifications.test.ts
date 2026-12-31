import * as Notifications from 'expo-notifications';
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import * as SecureStore from 'expo-secure-store';
import type { DbClient } from '../src/core/database/connection/adapter';
import {
  notifyDriveBackupFailedExhausted,
  notifyDriveBackupStarted,
  notifyDriveBackupStatus,
  notifyDriveBackupSucceeded,
} from '../src/services/drive/driveBackupNotifications';
import { clearMockSecureStore } from './mocks/expoSecureStore';

jest.mock('expo-notifications', () => ({
  AndroidImportance: { DEFAULT: 3 },
  AndroidNotificationVisibility: { PRIVATE: 0 },
  getPermissionsAsync: jest.fn(),
  setNotificationChannelAsync: jest.fn(),
  dismissNotificationAsync: jest.fn(),
  scheduleNotificationAsync: jest.fn(),
}));

function mockDb(notificationsEnabled: string | null): DbClient {
  return {
    get: jest.fn(async () =>
      notificationsEnabled === null ? undefined : { value: notificationsEnabled },
    ),
  } as unknown as DbClient;
}

describe('Google Drive backup notifications (driveBackupNotifications)', () => {
  beforeEach(() => {
    clearMockSecureStore();
    jest.clearAllMocks();
    jest.mocked(Notifications.getPermissionsAsync).mockResolvedValue({
      granted: true,
    } as Awaited<ReturnType<typeof Notifications.getPermissionsAsync>>);
    jest
      .mocked(Notifications.setNotificationChannelAsync)
      .mockResolvedValue(
        null as Awaited<ReturnType<typeof Notifications.setNotificationChannelAsync>>,
      );
    jest.mocked(Notifications.dismissNotificationAsync).mockResolvedValue(undefined);
    jest.mocked(Notifications.scheduleNotificationAsync).mockResolvedValue('notif-new');
  });

  it('skips scheduling when notifications setting is disabled or permission denied', async () => {
    await notifyDriveBackupStatus(mockDb('0'), 'Title', 'Body');
    expect(Notifications.scheduleNotificationAsync).not.toHaveBeenCalled();

    jest.mocked(Notifications.getPermissionsAsync).mockResolvedValueOnce({
      granted: false,
    } as Awaited<ReturnType<typeof Notifications.getPermissionsAsync>>);
    await notifyDriveBackupStatus(mockDb('1'), 'Title', 'Body');
    expect(Notifications.scheduleNotificationAsync).not.toHaveBeenCalled();
  });

  it('dismisses previous notification, schedules new one, and stores its ID', async () => {
    await SecureStore.setItemAsync('google_drive_notification_id', 'notif-old');
    await notifyDriveBackupStarted(mockDb('1'));

    expect(Notifications.dismissNotificationAsync).toHaveBeenCalledWith('notif-old');
    expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.objectContaining({
          title: 'Khisafe Backup',
          body: 'Automatic Google Drive backup started.',
          data: { type: 'drive_backup_status' },
        }),
        trigger: null,
      }),
    );
    expect(await SecureStore.getItemAsync('google_drive_notification_id')).toBe('notif-new');
  });

  it('sends distinct messages for success and exhausted failure helpers', async () => {
    await notifyDriveBackupSucceeded(mockDb('1'));
    expect(Notifications.scheduleNotificationAsync).toHaveBeenLastCalledWith(
      expect.objectContaining({
        content: expect.objectContaining({
          title: 'Khisafe Backup',
          body: 'Your automatic backup completed successfully.',
        }),
      }),
    );

    await notifyDriveBackupFailedExhausted(mockDb('1'));
    expect(Notifications.scheduleNotificationAsync).toHaveBeenLastCalledWith(
      expect.objectContaining({
        content: expect.objectContaining({
          title: 'Khisafe Backup Failed',
          body: expect.stringContaining('3 retry attempts'),
        }),
      }),
    );
  });

  it('swallows notification errors without throwing', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest
      .mocked(Notifications.scheduleNotificationAsync)
      .mockRejectedValueOnce(new Error('Notification service down'));

    await expect(notifyDriveBackupStatus(mockDb('1'), 'Title', 'Body')).resolves.toBeUndefined();
    expect(warnSpy).toHaveBeenCalledWith('[drive-backup] status_notification_failed');
    warnSpy.mockRestore();
  });
});
