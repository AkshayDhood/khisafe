import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';
import * as SecureStore from 'expo-secure-store';
import { getDatabase } from '../../core/database/connection/expoClient';
import { getGoogleOAuthConfig } from '../../core/google/googleOAuthConfig';
import { onUnifiedInvalidGrant } from '../../core/google/googleTokenManager';
import {
  DriveBackupBusyError,
  DriveBackupOperationError,
  executeDriveBackup,
  recoverAbandonedDriveBackup,
} from './driveBackupCoordinator';
import {
  isBackupDue,
  monthlyBackupPeriod,
  MONTHLY_BACKUP_WORK_INTERVAL_MINUTES,
} from './driveBackupSchedule';
import { getDriveBackupMetadata, saveDriveBackupMetadata } from './driveBackupState';

import {
  cancelScheduledDriveBackgroundBackup,
  getDriveBackupWorkStatus,
  isDriveBackupWorkManagerAvailable,
  scheduleDriveBackgroundBackup,
} from './driveBackupWorkManager';

export const DRIVE_BACKUP_TASK_NAME = 'khisafe-google-drive-monthly-backup';
const SCHEDULED_INTERVAL_KEY = 'google_background_task_interval';
const DRIVE_SCHEDULED_TRIGGER_KEY = 'google_drive_scheduled_trigger_ms';

async function markDriveReconnectRequired(): Promise<void> {
  const drive = await getDriveBackupMetadata();
  if (drive.account && drive.status !== 'reconnect_required') {
    await saveDriveBackupMetadata({
      ...drive,
      status: 'reconnect_required',
      lastErrorCategory: 'authentication',
    });
  }
  await syncGoogleBackgroundScheduler();
}

onUnifiedInvalidGrant(markDriveReconnectRequired);

TaskManager.defineTask(DRIVE_BACKUP_TASK_NAME, async () => {
  let shouldRetry = false;
  let config: ReturnType<typeof getGoogleOAuthConfig> = null;
  try {
    config = getGoogleOAuthConfig();
  } catch {
    // Ignore background configuration read failures.
  }

  let db: Awaited<ReturnType<typeof getDatabase>> | null = null;

  // Gmail has its own dedicated native WorkManager scheduler (GmailSyncWorker).
  // This task handles Google Drive backup only.
  if (isDriveBackupWorkManagerAvailable()) {
    return shouldRetry
      ? BackgroundTask.BackgroundTaskResult.Failed
      : BackgroundTask.BackgroundTaskResult.Success;
  }

  try {
    let metadata = await getDriveBackupMetadata();
    if (!metadata.automaticBackupEnabled || !metadata.account) {
      return shouldRetry
        ? BackgroundTask.BackgroundTaskResult.Failed
        : BackgroundTask.BackgroundTaskResult.Success;
    }
    if (metadata.status === 'running') {
      db = await getDatabase();
      metadata = await recoverAbandonedDriveBackup(db);
    }
    if (!isBackupDue(metadata.nextScheduledAt, new Date())) {
      return shouldRetry
        ? BackgroundTask.BackgroundTaskResult.Failed
        : BackgroundTask.BackgroundTaskResult.Success;
    }

    const currentPeriod =
      metadata.pendingPeriod ??
      (metadata.nextScheduledAt ? monthlyBackupPeriod(new Date(metadata.nextScheduledAt)) : null);
    if (currentPeriod && metadata.retriesExhaustedPeriod === currentPeriod) {
      return shouldRetry
        ? BackgroundTask.BackgroundTaskResult.Failed
        : BackgroundTask.BackgroundTaskResult.Success;
    }
    if (metadata.retryNextAt) {
      const nextRetryMs = Date.parse(metadata.retryNextAt);
      if (Number.isFinite(nextRetryMs) && Date.now() < nextRetryMs) {
        return BackgroundTask.BackgroundTaskResult.Failed;
      }
    }

    if (!config) {
      const failedMetadata = {
        ...metadata,
        status: 'failed' as const,
        lastErrorCategory: 'configuration' as const,
        pendingPeriod: metadata.pendingPeriod,
      };
      await saveDriveBackupMetadata(failedMetadata);
      return shouldRetry
        ? BackgroundTask.BackgroundTaskResult.Failed
        : BackgroundTask.BackgroundTaskResult.Success;
    }

    db = db ?? (await getDatabase());
    try {
      await executeDriveBackup(db, config, 'automatic');
    } catch (cause) {
      const latest = await getDriveBackupMetadata();
      const exhaustedNow =
        currentPeriod !== null && latest.retriesExhaustedPeriod === currentPeriod;
      if (
        !exhaustedNow &&
        ((cause instanceof DriveBackupOperationError && cause.retryable) ||
          cause instanceof DriveBackupBusyError)
      ) {
        shouldRetry = true;
      } else if (!exhaustedNow) {
        // Ignore Drive background task failures.
      }
    }
    return shouldRetry
      ? BackgroundTask.BackgroundTaskResult.Failed
      : BackgroundTask.BackgroundTaskResult.Success;
  } catch (cause) {
    if (cause instanceof DriveBackupOperationError && cause.retryable) {
      return BackgroundTask.BackgroundTaskResult.Failed;
    }
    if (cause instanceof DriveBackupBusyError) {
      return BackgroundTask.BackgroundTaskResult.Failed;
    }
    // Ignore Drive background task failures.
    return BackgroundTask.BackgroundTaskResult.Success;
  }
});

let schedulerSyncQueue: Promise<void> = Promise.resolve();

export function syncGoogleBackgroundScheduler(): Promise<void> {
  const run = schedulerSyncQueue.then(
    () => syncGoogleBackgroundSchedulerNow(),
    () => syncGoogleBackgroundSchedulerNow(),
  );
  schedulerSyncQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

async function syncGoogleBackgroundSchedulerNow(): Promise<void> {
  const drive = await getDriveBackupMetadata();
  const driveEnabled = drive.automaticBackupEnabled && Boolean(drive.account);

  // Keep Google Drive backup scheduled in its own independent WorkManager job
  // on Android when the native module is available.
  const useNativeDriveScheduler = isDriveBackupWorkManagerAvailable();
  if (useNativeDriveScheduler) {
    if (driveEnabled && drive.status !== 'reconnect_required' && drive.nextScheduledAt) {
      const triggerAtMs = Date.parse(drive.nextScheduledAt);
      if (Number.isFinite(triggerAtMs)) {
        const storedTrigger = await SecureStore.getItemAsync(DRIVE_SCHEDULED_TRIGGER_KEY);
        const workStatus = await getDriveBackupWorkStatus().catch(() => null);
        const hasLiveScheduled =
          workStatus?.scheduledState === 'ENQUEUED' ||
          workStatus?.scheduledState === 'RUNNING' ||
          workStatus?.scheduledState === 'BLOCKED';
        if (!hasLiveScheduled || storedTrigger !== String(triggerAtMs)) {
          await scheduleDriveBackgroundBackup(triggerAtMs);
          await SecureStore.setItemAsync(DRIVE_SCHEDULED_TRIGGER_KEY, String(triggerAtMs));
        }
      }
    } else {
      await cancelScheduledDriveBackgroundBackup().catch(() => false);
      await SecureStore.deleteItemAsync(DRIVE_SCHEDULED_TRIGGER_KEY);
    }
  }

  // Gmail is no longer scheduled via Expo BackgroundTask. This path preserves
  // Drive backup scheduling only.
  const shouldSchedule = !useNativeDriveScheduler && driveEnabled;
  const isRegistered = await TaskManager.isTaskRegisteredAsync(DRIVE_BACKUP_TASK_NAME);

  if (!shouldSchedule) {
    if (isRegistered) await BackgroundTask.unregisterTaskAsync(DRIVE_BACKUP_TASK_NAME);
    await SecureStore.deleteItemAsync(SCHEDULED_INTERVAL_KEY);
    return;
  }

  const desiredInterval = MONTHLY_BACKUP_WORK_INTERVAL_MINUTES;
  const registeredInterval = await SecureStore.getItemAsync(SCHEDULED_INTERVAL_KEY);
  if (!isRegistered || registeredInterval !== String(desiredInterval)) {
    const status = await BackgroundTask.getStatusAsync();
    if (status !== BackgroundTask.BackgroundTaskStatus.Available) {
      throw new Error('Android background scheduling is unavailable on this device.');
    }

    if (isRegistered) await BackgroundTask.unregisterTaskAsync(DRIVE_BACKUP_TASK_NAME);
    try {
      await BackgroundTask.registerTaskAsync(DRIVE_BACKUP_TASK_NAME, {
        minimumInterval: desiredInterval,
      });
    } catch (cause) {
      const previousInterval = Number(registeredInterval);
      if (isRegistered && Number.isInteger(previousInterval) && previousInterval > 0) {
        try {
          await BackgroundTask.registerTaskAsync(DRIVE_BACKUP_TASK_NAME, {
            minimumInterval: previousInterval,
          });
        } catch {
          // Ignore previous schedule restore failures.
        }
      }
      throw cause;
    }
    await SecureStore.setItemAsync(SCHEDULED_INTERVAL_KEY, String(desiredInterval));
  }
}
