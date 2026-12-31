import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';
import * as SecureStore from 'expo-secure-store';
import { getDatabase } from '../../core/database/connection/expoClient';
import { getGoogleOAuthConfig } from '../../core/google/googleOAuthConfig';
import { GoogleApiError } from '../../core/google/googleApiClient';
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
  isGmailSyncDue,
  reconcileGmailSyncState,
  synchronizeGmailTransactions,
} from '../gmail/gmailSyncCoordinator';
import { enqueueGmailBackgroundSync, isGmailWorkManagerAvailable } from '../gmail/gmailWorkManager';
import {
  getGmailSyncIntervalHours,
  getGmailSyncState,
  saveGmailSyncState,
} from '../gmail/gmailSyncState';

import {
  cancelScheduledDriveBackgroundBackup,
  getDriveBackupWorkStatus,
  isDriveBackupWorkManagerAvailable,
  scheduleDriveBackgroundBackup,
} from './driveBackupWorkManager';

export const DRIVE_BACKUP_TASK_NAME = 'khisafe-google-drive-monthly-backup';
const SCHEDULED_INTERVAL_KEY = 'google_background_task_interval';
const DRIVE_SCHEDULED_TRIGGER_KEY = 'google_drive_scheduled_trigger_ms';

async function markGoogleServicesReconnectRequired(): Promise<void> {
  const [drive, gmail] = await Promise.all([getDriveBackupMetadata(), getGmailSyncState()]);
  const updates: Promise<void>[] = [];
  if (drive.account && drive.status !== 'reconnect_required') {
    updates.push(
      saveDriveBackupMetadata({
        ...drive,
        status: 'reconnect_required',
        lastErrorCategory: 'authentication',
      }),
    );
  }
  if (gmail.account && gmail.status !== 'reconnect_required') {
    updates.push(
      saveGmailSyncState({
        ...gmail,
        status: 'reconnect_required',
        lastErrorCategory: 'authentication',
      }),
    );
  }
  if (updates.length > 0) await Promise.all(updates);
  await syncGoogleBackgroundScheduler();
}

onUnifiedInvalidGrant(markGoogleServicesReconnectRequired);

TaskManager.defineTask(DRIVE_BACKUP_TASK_NAME, async () => {
  let shouldRetry = false;
  let config: ReturnType<typeof getGoogleOAuthConfig> = null;
  try {
    config = getGoogleOAuthConfig();
  } catch {
    console.warn('[google-background] configuration_read_failed');
  }

  let db: Awaited<ReturnType<typeof getDatabase>> | null = null;
  try {
    db = await getDatabase();
    const [gmailState, intervalHours] = await Promise.all([
      reconcileGmailSyncState(db),
      getGmailSyncIntervalHours(),
    ]);
    if (config && isGmailSyncDue({ ...gmailState, syncIntervalHours: intervalHours })) {
      if (isGmailWorkManagerAvailable()) {
        await enqueueGmailBackgroundSync('automatic');
      } else {
        await synchronizeGmailTransactions(db, config, 'automatic', {
          managedByWorkManager: true,
        });
      }
    } else if (gmailState.account && !config && gmailState.status !== 'reconnect_required') {
      await saveGmailSyncState({
        ...gmailState,
        status: 'failed',
        lastErrorCategory: 'configuration',
      });
    }
  } catch (cause) {
    if (cause instanceof GoogleApiError && cause.retryable) shouldRetry = true;
    console.warn('[gmail-sync] background_task_failed');
    try {
      await syncGoogleBackgroundScheduler();
    } catch {
      console.warn('[google-background] scheduler_update_failed');
    }
  }

  // When the dedicated native Drive WorkManager worker is available on Android,
  // Drive backup executes in its own independent unique work chain so Gmail sync
  // and Drive backup never block, cancel, or duplicate each other.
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
        console.warn('[drive-backup] background_task_failed');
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
    console.warn('[drive-backup] background_task_failed');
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
  const [drive, gmail] = await Promise.all([getDriveBackupMetadata(), getGmailSyncState()]);
  const driveEnabled = drive.automaticBackupEnabled && Boolean(drive.account);
  const gmailEnabled =
    Boolean(gmail.account) &&
    gmail.status !== 'reconnect_required' &&
    gmail.detectionEnabled !== false;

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

  const shouldSchedule = gmailEnabled || (!useNativeDriveScheduler && driveEnabled);
  const isRegistered = await TaskManager.isTaskRegisteredAsync(DRIVE_BACKUP_TASK_NAME);

  if (!shouldSchedule) {
    if (isRegistered) await BackgroundTask.unregisterTaskAsync(DRIVE_BACKUP_TASK_NAME);
    await SecureStore.deleteItemAsync(SCHEDULED_INTERVAL_KEY);
    return;
  }

  const gmailIntervalHours = gmailEnabled ? await getGmailSyncIntervalHours() : null;
  const desiredInterval =
    gmailIntervalHours !== null ? gmailIntervalHours * 60 : MONTHLY_BACKUP_WORK_INTERVAL_MINUTES;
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
          console.warn('[google-background] previous_schedule_restore_failed');
        }
      }
      throw cause;
    }
    await SecureStore.setItemAsync(SCHEDULED_INTERVAL_KEY, String(desiredInterval));
  }
}
