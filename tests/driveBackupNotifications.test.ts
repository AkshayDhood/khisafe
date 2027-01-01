import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  notifyAutoBackupAccountDisconnected,
  notifyAutoBackupCompleted,
  notifyAutoBackupFailed,
  notifyAutoBackupRunning,
} from '../src/services/drive/driveBackupNotifications';
import * as workManager from '../src/services/drive/driveBackupWorkManager';

jest.mock('../src/services/drive/driveBackupWorkManager', () => ({
  showDriveBackupNotification: jest.fn(async () => undefined),
}));

describe('Google Drive automatic backup notifications bridge', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('routes each lifecycle state to the native single-ID notification module', async () => {
    await notifyAutoBackupRunning();
    expect(workManager.showDriveBackupNotification).toHaveBeenLastCalledWith('running', true);

    await notifyAutoBackupCompleted();
    expect(workManager.showDriveBackupNotification).toHaveBeenLastCalledWith('completed', true);

    await notifyAutoBackupFailed();
    expect(workManager.showDriveBackupNotification).toHaveBeenLastCalledWith('failed', true);

    await notifyAutoBackupAccountDisconnected();
    expect(workManager.showDriveBackupNotification).toHaveBeenLastCalledWith(
      'account_disconnected',
      true,
    );
  });
});
