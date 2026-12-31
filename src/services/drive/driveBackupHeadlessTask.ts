import { AppRegistry, Platform } from 'react-native';
import { getDatabase } from '../../core/database/connection/expoClient';
import { getGoogleOAuthConfig } from '../../core/google/googleOAuthConfig';
import {
  DriveBackupBusyError,
  DriveBackupOperationError,
  executeDriveBackup,
  recoverAbandonedDriveBackup,
} from './driveBackupCoordinator';
import { isBackupDue, monthlyBackupPeriod, nextMonthlyBackupDate } from './driveBackupSchedule';
import { getDriveBackupMetadata, saveDriveBackupMetadata } from './driveBackupState';
import {
  reportDriveBackupTaskResult,
  scheduleDriveBackgroundBackup,
} from './driveBackupWorkManager';

export const DRIVE_BACKUP_HEADLESS_TASK_KEY = 'KhisafeDriveBackupTask';

type DriveBackupTaskData = {
  workRequestId?: string;
  source?: string;
  triggerKind?: string;
  runAttemptCount?: number;
};

async function ensureNextMonthlyTriggerPersisted(
  metadata: Awaited<ReturnType<typeof getDriveBackupMetadata>>,
): Promise<void> {
  if (!metadata.account || !metadata.automaticBackupEnabled) return;
  const now = new Date();
  const existingNextMs = metadata.nextScheduledAt ? Date.parse(metadata.nextScheduledAt) : NaN;
  const nextMs =
    Number.isFinite(existingNextMs) && existingNextMs > now.getTime() + 60_000
      ? existingNextMs
      : nextMonthlyBackupDate(now, metadata.monthlyBackupDay).getTime();
  await scheduleDriveBackgroundBackup(nextMs);
}

async function runDriveBackupHeadlessTask(taskData: DriveBackupTaskData = {}): Promise<void> {
  const workRequestId = typeof taskData.workRequestId === 'string' ? taskData.workRequestId : '';
  const source: 'manual' | 'automatic' = taskData.source === 'manual' ? 'manual' : 'automatic';
  let lastKnownMetadata: Awaited<ReturnType<typeof getDriveBackupMetadata>> | null = null;

  try {
    const config = getGoogleOAuthConfig();
    const db = await getDatabase();
    let metadata = await getDriveBackupMetadata();
    lastKnownMetadata = metadata;

    if (!metadata.account) {
      await reportDriveBackupTaskResult(workRequestId, 'cancelled');
      return;
    }

    if (source === 'automatic' && !metadata.automaticBackupEnabled) {
      await reportDriveBackupTaskResult(workRequestId, 'cancelled');
      return;
    }

    if (metadata.status === 'reconnect_required' && source === 'automatic') {
      await ensureNextMonthlyTriggerPersisted(metadata);
      await reportDriveBackupTaskResult(workRequestId, 'failed');
      return;
    }

    if (metadata.status === 'running') {
      metadata = await recoverAbandonedDriveBackup(db);
      lastKnownMetadata = metadata;
    }

    if (source === 'automatic') {
      const now = new Date();
      const due = isBackupDue(metadata.nextScheduledAt, now);
      if (!due && !metadata.pendingPeriod) {
        await ensureNextMonthlyTriggerPersisted(metadata);
        await reportDriveBackupTaskResult(workRequestId, 'success');
        return;
      }

      const currentPeriod =
        metadata.pendingPeriod ??
        (metadata.nextScheduledAt ? monthlyBackupPeriod(new Date(metadata.nextScheduledAt)) : null);
      if (currentPeriod && metadata.retriesExhaustedPeriod === currentPeriod) {
        await ensureNextMonthlyTriggerPersisted(metadata);
        await reportDriveBackupTaskResult(workRequestId, 'success');
        return;
      }
    }

    if (!config) {
      const failedMeta = {
        ...metadata,
        status: 'failed' as const,
        lastErrorCategory: 'configuration' as const,
      };
      await saveDriveBackupMetadata(failedMeta);
      if (source === 'automatic') {
        await ensureNextMonthlyTriggerPersisted(failedMeta);
      }
      await reportDriveBackupTaskResult(workRequestId, 'failed');
      return;
    }

    const updated = await executeDriveBackup(db, config, source);
    lastKnownMetadata = updated;

    if (updated.automaticBackupEnabled && updated.nextScheduledAt) {
      const nextMs = Date.parse(updated.nextScheduledAt);
      if (Number.isFinite(nextMs)) {
        await scheduleDriveBackgroundBackup(nextMs);
      }
    }

    await reportDriveBackupTaskResult(workRequestId, 'success');
  } catch (cause) {
    if (source === 'automatic' && lastKnownMetadata) {
      await ensureNextMonthlyTriggerPersisted(lastKnownMetadata).catch(() => undefined);
    }
    if (cause instanceof DriveBackupBusyError) {
      await reportDriveBackupTaskResult(workRequestId, 'retry');
      return;
    }
    if (cause instanceof DriveBackupOperationError) {
      if (cause.category === 'authentication' || cause.category === 'vault_locked') {
        await reportDriveBackupTaskResult(workRequestId, 'failed');
        return;
      }
      await reportDriveBackupTaskResult(workRequestId, cause.retryable ? 'retry' : 'failed');
      return;
    }
    console.warn('[drive-backup] headless_task_error');
    await reportDriveBackupTaskResult(workRequestId, 'failed');
  }
}

if (Platform.OS === 'android') {
  AppRegistry.registerHeadlessTask(
    DRIVE_BACKUP_HEADLESS_TASK_KEY,
    () => runDriveBackupHeadlessTask,
  );
}
