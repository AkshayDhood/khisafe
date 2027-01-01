import { AppRegistry, Platform } from 'react-native';
import { getDatabase } from '../../core/database/connection/expoClient';
import { getGoogleOAuthConfig } from '../../core/google/googleOAuthConfig';
import {
  disableAutoBackupForAuthUnavailable,
  DriveBackupBusyError,
  DriveBackupOperationError,
  executeDriveBackup,
} from './driveBackupCoordinator';
import { isBackupDue, monthlyBackupPeriod, nextMonthlyBackupDate } from './driveBackupSchedule';
import { getDriveBackupMetadata, saveDriveBackupMetadata } from './driveBackupState';
import {
  reportDriveBackupTaskResult,
  scheduleDriveBackgroundBackup,
  type DriveBackupWorkOutcome,
} from './driveBackupWorkManager';

export const DRIVE_BACKUP_HEADLESS_TASK_KEY = 'KhisafeDriveBackupTask';

type DriveBackupTaskData = {
  workRequestId?: string;
  triggerKind?: string;
};

async function persistNextMonthSchedule(
  metadata: Awaited<ReturnType<typeof getDriveBackupMetadata>>,
): Promise<void> {
  if (!metadata.account || !metadata.automaticBackupEnabled) return;
  const now = new Date();
  const existingNextMs = metadata.nextScheduledAt
    ? Date.parse(metadata.nextScheduledAt)
    : Number.NaN;
  const nextMs =
    Number.isFinite(existingNextMs) && existingNextMs > now.getTime() + 60_000
      ? existingNextMs
      : nextMonthlyBackupDate(now).getTime();
  await scheduleDriveBackgroundBackup(nextMs);
}

async function runDriveBackupHeadlessTask(taskData: DriveBackupTaskData = {}): Promise<void> {
  const workRequestId = typeof taskData.workRequestId === 'string' ? taskData.workRequestId : '';
  const triggerKind = taskData.triggerKind === 'retry' ? 'retry' : 'scheduled';
  let lastKnownMetadata: Awaited<ReturnType<typeof getDriveBackupMetadata>> | null = null;

  const finish = async (outcome: DriveBackupWorkOutcome) => {
    await reportDriveBackupTaskResult(workRequestId, outcome);
  };

  try {
    const metadata = await getDriveBackupMetadata();
    lastKnownMetadata = metadata;

    // Missed/disabled policy: if Auto Backup is disabled or account is missing,
    // skip without performing a catch-up backup.
    if (!metadata.account || !metadata.automaticBackupEnabled) {
      await finish('cancelled');
      return;
    }

    if (metadata.status === 'account_unavailable') {
      await disableAutoBackupForAuthUnavailable();
      await finish('cancelled');
      return;
    }

    const now = new Date();
    const currentPeriod = monthlyBackupPeriod(now);

    if (metadata.exhaustedPeriod === currentPeriod) {
      await persistNextMonthSchedule(metadata);
      await finish('success');
      return;
    }

    if (triggerKind === 'scheduled' && !isBackupDue(metadata.nextScheduledAt, now)) {
      await persistNextMonthSchedule(metadata);
      await finish('success');
      return;
    }

    const config = getGoogleOAuthConfig();
    if (!config) {
      const nextMonth = nextMonthlyBackupDate(now).toISOString();
      const failedMeta = {
        ...metadata,
        status: 'failed' as const,
        lastErrorCategory: 'configuration' as const,
        nextScheduledAt: nextMonth,
      };
      await saveDriveBackupMetadata(failedMeta);
      await persistNextMonthSchedule(failedMeta);
      await finish('failed');
      return;
    }

    const db = await getDatabase();
    const updated = await executeDriveBackup(db, config, 'automatic');
    lastKnownMetadata = updated;

    if (updated.automaticBackupEnabled && updated.nextScheduledAt) {
      const nextMs = Date.parse(updated.nextScheduledAt);
      if (Number.isFinite(nextMs)) {
        await scheduleDriveBackgroundBackup(nextMs);
      }
    }

    await finish('success');
  } catch (cause) {
    if (cause instanceof DriveBackupBusyError) {
      // Manual backup or restore holds the shared lock. Preserve opportunity
      // without consuming a retry attempt.
      await finish('busy');
      return;
    }

    if (cause instanceof DriveBackupOperationError) {
      switch (cause.disposition) {
        case 'retry_1m':
          await finish('retry_1m');
          return;
        case 'retry_2m':
          await finish('retry_2m');
          return;
        case 'wait_network':
          // Network interruption does NOT consume a retry attempt.
          await finish('wait_network');
          return;
        case 'auth_disabled':
          await finish('cancelled');
          return;
        case 'exhausted':
        case 'failed':
          if (lastKnownMetadata) {
            await persistNextMonthSchedule(lastKnownMetadata).catch(() => undefined);
          }
          await finish('failed');
          return;
      }
    }

    await finish('wait_network');
  }
}

if (Platform.OS === 'android') {
  AppRegistry.registerHeadlessTask(
    DRIVE_BACKUP_HEADLESS_TASK_KEY,
    () => runDriveBackupHeadlessTask,
  );
}
