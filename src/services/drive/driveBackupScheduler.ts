import * as SecureStore from 'expo-secure-store';
import { getDriveBackupMetadata, saveDriveBackupMetadata } from './driveBackupState';
import { nextMonthlyBackupDate } from './driveBackupSchedule';
import {
  cancelScheduledDriveBackgroundBackup,
  getDriveBackupWorkStatus,
  isDriveBackupWorkManagerAvailable,
  scheduleDriveBackgroundBackup,
} from './driveBackupWorkManager';

const DRIVE_SCHEDULED_TRIGGER_KEY = 'google_drive_scheduled_trigger_ms';

let schedulerSyncQueue: Promise<void> = Promise.resolve();

/**
 * Serializes reconciliation between persisted Auto Backup state and Android
 * WorkManager's unique calendar-based OneTimeWorkRequest.
 *
 * Uses native Android WorkManager exclusively — completely independent of
 * Gmail Sync and free of legacy Expo BackgroundTask code.
 */
export function syncDriveAutoBackupScheduler(): Promise<void> {
  const run = schedulerSyncQueue.then(
    () => syncNow(),
    () => syncNow(),
  );
  schedulerSyncQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

async function syncNow(): Promise<void> {
  if (!isDriveBackupWorkManagerAvailable()) return;

  const metadata = await getDriveBackupMetadata();
  const shouldSchedule =
    metadata.automaticBackupEnabled &&
    Boolean(metadata.account) &&
    metadata.status !== 'account_unavailable';

  if (!shouldSchedule) {
    await cancelScheduledDriveBackgroundBackup().catch(() => false);
    await SecureStore.deleteItemAsync(DRIVE_SCHEDULED_TRIGGER_KEY);
    return;
  }

  let triggerAtMs = metadata.nextScheduledAt ? Date.parse(metadata.nextScheduledAt) : Number.NaN;
  if (!Number.isFinite(triggerAtMs)) {
    const nextDate = nextMonthlyBackupDate(new Date());
    triggerAtMs = nextDate.getTime();
    await saveDriveBackupMetadata({
      ...metadata,
      nextScheduledAt: nextDate.toISOString(),
      status: metadata.status === 'running' ? 'running' : 'scheduled',
    });
  }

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

export async function cancelDriveAutoBackupSchedule(): Promise<void> {
  await cancelScheduledDriveBackgroundBackup().catch(() => false);
  await SecureStore.deleteItemAsync(DRIVE_SCHEDULED_TRIGGER_KEY);
}
