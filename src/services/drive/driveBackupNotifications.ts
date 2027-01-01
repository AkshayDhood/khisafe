import { showDriveBackupNotification } from './driveBackupWorkManager';

/**
 * Thin JS bridge to the native Android state-based notification helper
 * (`DriveBackupNotifications.kt`), which maintains one stable notification ID
 * for all Automatic Backup lifecycle transitions.
 */

export async function notifyAutoBackupRunning(): Promise<void> {
  await showDriveBackupNotification('running', true);
}

export async function notifyAutoBackupCompleted(): Promise<void> {
  await showDriveBackupNotification('completed', true);
}

export async function notifyAutoBackupFailed(): Promise<void> {
  await showDriveBackupNotification('failed', true);
}

export async function notifyAutoBackupAccountDisconnected(): Promise<void> {
  await showDriveBackupNotification('account_disconnected', true);
}
