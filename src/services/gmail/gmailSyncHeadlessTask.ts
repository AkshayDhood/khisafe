import { AppRegistry, Platform } from 'react-native';
import { getDatabase } from '../../core/database/connection/expoClient';
import { getGoogleOAuthConfig } from '../../core/google/googleOAuthConfig';
import {
  clearOrphanedGmailSyncLock,
  isRetryableGmailSyncError,
  synchronizeGmailTransactions,
  type GmailSyncMode,
} from './gmailSyncCoordinator';
import { getEmailDetectionEnabled, getGmailSyncState, saveGmailSyncState } from './gmailSyncState';
import { reportGmailTaskResult } from './gmailWorkManager';

export const GMAIL_SYNC_HEADLESS_TASK_KEY = 'KhisafeGmailSyncTask';

type GmailSyncTaskData = {
  workRequestId?: string;
  mode?: string;
  runAttemptCount?: number;
};

async function runGmailSyncHeadlessTask(taskData: GmailSyncTaskData = {}): Promise<void> {
  const workRequestId = typeof taskData.workRequestId === 'string' ? taskData.workRequestId : '';
  const mode: GmailSyncMode = taskData.mode === 'manual' ? 'manual' : 'automatic';

  try {
    const config = getGoogleOAuthConfig();
    const [state, detectionEnabled] = await Promise.all([
      getGmailSyncState(),
      getEmailDetectionEnabled(),
    ]);

    if (!state.account || !state.connectionId || state.status === 'reconnect_required') {
      await reportGmailTaskResult(workRequestId, 'cancelled');
      return;
    }
    if (!detectionEnabled) {
      await saveGmailSyncState({
        ...state,
        status: 'cancelled',
        activeSyncId: null,
        workRequestId: null,
      });
      await reportGmailTaskResult(workRequestId, 'cancelled');
      return;
    }
    if (!config) {
      await saveGmailSyncState({
        ...state,
        status: 'failed',
        activeSyncId: null,
        lastErrorCategory: 'configuration',
      });
      await reportGmailTaskResult(workRequestId, 'failed');
      return;
    }

    const db = await getDatabase();
    // Since WorkManager guarantees a single unique worker executes at a time,
    // any lock left behind without an active in-process sync is orphaned from a dead process.
    await clearOrphanedGmailSyncLock(db);

    const result = await synchronizeGmailTransactions(db, config, mode, {
      workRequestId,
      managedByWorkManager: true,
    });

    if (result.partial && result.failedMessages > 0) {
      const latest = await getGmailSyncState();
      const isTransient =
        latest.lastErrorCategory === 'network' ||
        latest.lastErrorCategory === 'rate_limit' ||
        latest.lastErrorCategory === 'server';
      await reportGmailTaskResult(workRequestId, isTransient ? 'retry' : 'success');
      return;
    }

    await reportGmailTaskResult(workRequestId, 'success');
  } catch (cause) {
    const retryable = isRetryableGmailSyncError(cause);
    console.warn(`[gmail-sync] headless_task_error retryable=${retryable}`);
    await reportGmailTaskResult(workRequestId, retryable ? 'retry' : 'failed');
  }
}

if (Platform.OS === 'android') {
  AppRegistry.registerHeadlessTask(GMAIL_SYNC_HEADLESS_TASK_KEY, () => runGmailSyncHeadlessTask);
}
