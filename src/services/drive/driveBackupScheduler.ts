import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';
import { getDatabase } from '../../core/database/connection/expoClient';
import { getGoogleOAuthConfig } from '../../core/google/googleOAuthConfig';
import {
  DriveBackupBusyError,
  DriveBackupOperationError,
  executeDriveBackup,
  recoverAbandonedDriveBackup,
} from './driveBackupCoordinator';
import { isBackupDue, MONTHLY_BACKUP_WORK_INTERVAL_MINUTES } from './driveBackupSchedule';
import { getDriveBackupMetadata, saveDriveBackupMetadata } from './driveBackupState';

export const DRIVE_BACKUP_TASK_NAME = 'khisafe-google-drive-monthly-backup';

TaskManager.defineTask(DRIVE_BACKUP_TASK_NAME, async () => {
  try {
    let metadata = await getDriveBackupMetadata();
    if (!metadata.automaticBackupEnabled || !metadata.account) {
      return BackgroundTask.BackgroundTaskResult.Success;
    }
    let db: Awaited<ReturnType<typeof getDatabase>> | null = null;
    if (metadata.status === 'running') {
      db = await getDatabase();
      metadata = await recoverAbandonedDriveBackup(db);
    }
    if (!isBackupDue(metadata.nextScheduledAt, new Date())) {
      return BackgroundTask.BackgroundTaskResult.Success;
    }

    const config = getGoogleOAuthConfig();
    if (!config) {
      const failedMetadata = {
        ...metadata,
        status: 'failed' as const,
        lastErrorCategory: 'configuration' as const,
        pendingPeriod: metadata.pendingPeriod,
      };
      await saveDriveBackupMetadata(failedMetadata);
      return BackgroundTask.BackgroundTaskResult.Success;
    }

    db = db ?? (await getDatabase());
    await executeDriveBackup(db, config, 'automatic');
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch (cause) {
    if (cause instanceof DriveBackupOperationError && cause.retryable) {
      return BackgroundTask.BackgroundTaskResult.Failed;
    }
    if (cause instanceof DriveBackupBusyError) {
      return BackgroundTask.BackgroundTaskResult.Failed;
    }
    console.warn('[drive-backup] background_task_failed');
    return BackgroundTask.BackgroundTaskResult.Success;
  }
});

export async function syncDriveBackupScheduler(enabled: boolean): Promise<void> {
  const isRegistered = await TaskManager.isTaskRegisteredAsync(DRIVE_BACKUP_TASK_NAME);

  if (!enabled) {
    if (isRegistered) await BackgroundTask.unregisterTaskAsync(DRIVE_BACKUP_TASK_NAME);
    return;
  }

  const status = await BackgroundTask.getStatusAsync();
  if (status !== BackgroundTask.BackgroundTaskStatus.Available) {
    throw new Error('Android background scheduling is unavailable on this device.');
  }
  if (!isRegistered) {
    await BackgroundTask.registerTaskAsync(DRIVE_BACKUP_TASK_NAME, {
      minimumInterval: MONTHLY_BACKUP_WORK_INTERVAL_MINUTES,
    });
  }
}
