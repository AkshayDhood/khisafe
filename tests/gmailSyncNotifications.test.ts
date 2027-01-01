import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import * as Notifications from 'expo-notifications';
import type { DbClient } from '../src/core/database/connection/adapter';
import {
  GMAIL_SYNC_NOTIFICATION_ID,
  dismissGmailSyncNotification,
  notifyGmailSyncCompleted,
  notifyGmailSyncFailure,
  notifyGmailSyncStarted,
} from '../src/services/gmail/gmailSyncNotifications';

function makeDb(notificationsEnabled: boolean): DbClient {
  return {
    get: jest.fn(async () => ({ value: notificationsEnabled ? '1' : '0' })),
  } as unknown as DbClient;
}

describe('gmailSyncNotifications', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
  });

  it('uses one stable notification identifier for start, retry 2/3, retry 3/3, and outcomes', async () => {
    const db = makeDb(true);
    const scheduleSpy = jest.spyOn(Notifications, 'scheduleNotificationAsync');

    await notifyGmailSyncStarted(db, 1, 3);
    await notifyGmailSyncStarted(db, 2, 3);
    await notifyGmailSyncStarted(db, 3, 3);
    await notifyGmailSyncCompleted(db, 'cycle-1:success', 2, {
      checkedMessages: 5,
      failedParseCount: 0,
      partial: false,
    });
    await notifyGmailSyncCompleted(db, 'cycle-2:partial', 1, {
      checkedMessages: 4,
      failedParseCount: 1,
      partial: true,
    });
    await notifyGmailSyncFailure(db, 'cycle-3:failed', {
      reason: 'Network unavailable',
      networkRetriesExhausted: true,
    });

    expect(scheduleSpy).toHaveBeenCalledTimes(6);
    for (const call of scheduleSpy.mock.calls) {
      expect(call[0].identifier).toBe(GMAIL_SYNC_NOTIFICATION_ID);
    }

    expect(scheduleSpy.mock.calls[0][0].content.title).toBe('Gmail sync running');
    expect(scheduleSpy.mock.calls[1][0].content.title).toBe('Gmail sync running (retry 2/3)');
    expect(scheduleSpy.mock.calls[2][0].content.title).toBe('Gmail sync running (retry 3/3)');
    expect(scheduleSpy.mock.calls[3][0].content.title).toBe('Gmail sync successful');
    expect(scheduleSpy.mock.calls[3][0].content.body).toContain('5 checked');
    expect(scheduleSpy.mock.calls[3][0].content.body).toContain('2 detected');
    expect(scheduleSpy.mock.calls[4][0].content.title).toBe('Gmail sync partially successful');
    expect(scheduleSpy.mock.calls[4][0].content.body).toContain('1 failed to parse');
    expect(scheduleSpy.mock.calls[5][0].content.title).toBe('Gmail sync failed');
    expect(scheduleSpy.mock.calls[5][0].content.body).toContain('Network unavailable');
  });

  it('does not post notifications when notifications_enabled is off', async () => {
    const db = makeDb(false);
    const scheduleSpy = jest.spyOn(Notifications, 'scheduleNotificationAsync');

    await notifyGmailSyncStarted(db, 1, 3);
    await notifyGmailSyncCompleted(db, 'cycle-1:success', 1);
    await notifyGmailSyncFailure(db, 'cycle-1:failed');

    expect(scheduleSpy).not.toHaveBeenCalled();
  });

  it('does not post notifications when OS notification permission is denied', async () => {
    const db = makeDb(true);
    jest.spyOn(Notifications, 'getPermissionsAsync').mockResolvedValueOnce({
      status: 'denied',
      granted: false,
      expires: 'never',
      canAskAgain: true,
    } as never);
    const scheduleSpy = jest.spyOn(Notifications, 'scheduleNotificationAsync');

    await notifyGmailSyncStarted(db, 1, 3);

    expect(scheduleSpy).not.toHaveBeenCalled();
  });

  it('dismisses using the stable notification identifier', async () => {
    const dismissSpy = jest.spyOn(Notifications, 'dismissNotificationAsync');
    await dismissGmailSyncNotification();
    expect(dismissSpy).toHaveBeenCalledWith(GMAIL_SYNC_NOTIFICATION_ID);
  });
});
