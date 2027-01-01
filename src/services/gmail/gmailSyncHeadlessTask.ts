import { AppRegistry, Platform } from 'react-native';
import { getDatabase } from '../../core/database/connection/expoClient';
import { getGoogleOAuthConfig } from '../../core/google/googleOAuthConfig';
import { GoogleReauthorizationRequiredError } from '../../core/google/googleTokenManager';
import {
  clearOrphanedGmailSyncLock,
  synchronizeGmailTransactions,
  type GmailSyncMode,
} from './gmailSyncCoordinator';
import {
  getEmailDetectionEnabled,
  getGmailSyncIntervalHours,
  getGmailSyncState,
  saveGmailSyncState,
  updateGmailSyncState,
} from './gmailSyncState';
import { reportGmailTaskResult } from './gmailWorkManager';

export const GMAIL_SYNC_HEADLESS_TASK_KEY = 'KhisafeGmailSyncTask';

type GmailSyncTaskData = {
  workRequestId?: string;
  mode?: string;
  triggerKind?: string;
  cycleId?: string;
};

async function runGmailSyncHeadlessTask(taskData: GmailSyncTaskData = {}): Promise<void> {
  const workRequestId = typeof taskData.workRequestId === 'string' ? taskData.workRequestId : '';
  const mode: GmailSyncMode = taskData.mode === 'manual' ? 'manual' : 'automatic';
  const cycleId = typeof taskData.cycleId === 'string' && taskData.cycleId ? taskData.cycleId : '';

  try {
    const config = getGoogleOAuthConfig();
    const [state, detectionEnabled, intervalHours] = await Promise.all([
      getGmailSyncState(),
      getEmailDetectionEnabled(),
      getGmailSyncIntervalHours(),
    ]);

    if (!state.account || !state.connectionId || state.status === 'reconnect_required') {
      await reportGmailTaskResult(workRequestId, 'auth_required', Date.now(), true);
      return;
    }
    if (!detectionEnabled) {
      await saveGmailSyncState({
        ...state,
        status: 'cancelled',
        activeSyncId: null,
        currentCycleId: null,
        workRequestId: null,
      });
      await reportGmailTaskResult(workRequestId, 'cancelled', Date.now(), true);
      return;
    }
    if (!config) {
      const completedAtMs = Date.now();
      const completedAtIso = new Date(completedAtMs).toISOString();
      const nextScheduledAtIso = new Date(
        completedAtMs + intervalHours * 60 * 60_000,
      ).toISOString();
      await updateGmailSyncState((current) => ({
        ...current,
        status: 'failed',
        activeSyncId: null,
        currentCycleId: null,
        lastCycleCompletedAt: completedAtIso,
        lastCycleOutcome: 'failed',
        nextScheduledAt: nextScheduledAtIso,
        lastErrorCategory: 'configuration',
      }));
      await reportGmailTaskResult(workRequestId, 'failed', completedAtMs, false);
      return;
    }

    const db = await getDatabase();
    // Since native GmailSyncWorker guarantees single-flight execution before starting this
    // Headless JS task, any lingering SQLite lock without an active in-process sync is
    // orphaned from a previously terminated process and safe to clear.
    await clearOrphanedGmailSyncLock(db);

    const result = await synchronizeGmailTransactions(db, config, mode, {
      workRequestId,
      cycleId: cycleId || undefined,
      managedByWorkManager: true,
    });

    const completedAtMs = Date.parse(result.completedAt);
    const resolvedCompletedAtMs = Number.isFinite(completedAtMs) ? completedAtMs : Date.now();
    await reportGmailTaskResult(
      workRequestId,
      result.partial ? 'partial' : 'success',
      resolvedCompletedAtMs,
      false,
    );
  } catch (cause) {
    const completedAtMs = Date.now();
    const isAuthError = cause instanceof GoogleReauthorizationRequiredError;
    const latest = await getGmailSyncState().catch(() => null);
    const shouldDisable = isAuthError || latest?.status === 'reconnect_required';
    await reportGmailTaskResult(
      workRequestId,
      shouldDisable ? 'auth_required' : 'failed',
      completedAtMs,
      shouldDisable,
    );
  }
}

if (Platform.OS === 'android') {
  AppRegistry.registerHeadlessTask(GMAIL_SYNC_HEADLESS_TASK_KEY, () => runGmailSyncHeadlessTask);
}
