import { CryptoDigestAlgorithm, CryptoEncoding, digestStringAsync } from 'expo-crypto';
import { AppState } from 'react-native';
import type { DbClient } from '../../core/database/connection/adapter';
import { GoogleApiClient, GoogleApiError } from '../../core/google/googleApiClient';
import type { GoogleOAuthConfig } from '../../core/google/googleOAuthConfig';
import {
  GoogleReauthorizationRequiredError,
  GoogleTokenManager,
} from '../../core/google/googleTokenManager';
import {
  createPendingTransaction,
  type CreatePendingTransactionResult,
} from '../../core/database/repositories/smsReview';
import { listAccounts } from '../../core/database/repositories/accounts';
import { listCategories } from '../../core/database/repositories/categories';
import { listCustomSmsRules, type CustomSmsRule } from '../../core/database/repositories/smsRules';
import type { PendingTransactionSource } from '../../shared/types/domain';
import { matchGmailTransactionAccounts } from './gmailAccountMatcher';
import {
  countInlineImages,
  GmailApi,
  gmailHeader,
  hasAttachmentOrNonTextPart,
  isDeletedGmailMessageError,
  type GmailMessage,
  type GmailMessagePart,
} from './gmailApi';
import { decodeMimeHeader, extractEmailMessageText } from './gmailEmailExtractor';
import {
  GMAIL_PARSER_VERSION,
  identifyGmailInstitution,
  isConfirmedNonTransactionGmailEmail,
  isLikelyGmailTransactionEmail,
  parseGmailTransactions,
} from './gmailTransactionParser';
import {
  DEFAULT_GMAIL_SYNC_INTERVAL_HOURS,
  getEmailDetectionEnabled,
  getGmailSyncIntervalHours,
  getGmailSyncState,
  normalizeGmailSyncIntervalHours,
  pickLatestSyncResult,
  saveAccountGmailCheckpoint,
  saveGmailSyncState,
  updateGmailSyncState,
  upsertPendingManualResult,
  type GmailSyncErrorCategory,
  type GmailSyncState,
  type GmailSyncSummary,
  type GmailSyncWindowKind,
} from './gmailSyncState';
import { getGmailSyncWorkStatus, type GmailWorkStatus } from './gmailWorkManager';
import {
  dismissGmailSyncNotification,
  notifyGmailSyncCompleted,
  notifyGmailSyncFailure,
  notifyGmailSyncStarted,
} from './gmailSyncNotifications';
import { createId } from '../../shared/utils/ids';

export const GMAIL_MAX_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;
export const GMAIL_RETRY_RETENTION_MS = GMAIL_MAX_LOOKBACK_MS;
export const GMAIL_INITIAL_LOOKBACK_MS = GMAIL_MAX_LOOKBACK_MS;
export const GMAIL_CHECKPOINT_OVERLAP_MS = 5 * 60 * 1000;
export const GMAIL_MESSAGE_MAX_RETRY_ATTEMPTS = 3;

const GMAIL_PENDING_SOURCE: PendingTransactionSource = 'email';
const GMAIL_BODY_MAX_BYTES = 1_500_000;
const GMAIL_SYNC_LOCK_KEY = 'gmail_sync_runtime_lock';
/** Exact total attempts per sync cycle (1 initial + 2 retries). */
export const GMAIL_MAX_CYCLE_ATTEMPTS = 3;
/** Bounded delays (ms) between attempt 1→2 and attempt 2→3. */
export const GMAIL_CYCLE_RETRY_DELAYS_MS = [10_000, 20_000] as const;

export type GmailSyncMode = 'manual' | 'automatic';

export class GmailRetryStateCorruptError extends Error {
  constructor() {
    super(
      'Gmail retry metadata could not be read safely; checkpoint advancement paused to avoid losing emails.',
    );
    this.name = 'GmailRetryStateCorruptError';
  }
}

export type GmailMessageRetryReason =
  | 'transient_api'
  | 'subject_filtered'
  | 'attachment_or_mime'
  | 'oversized_or_no_text'
  | 'empty_body'
  | 'unparsed';

type GmailMessageRetryEntry = {
  messageId: string;
  reason: GmailMessageRetryReason;
  attempts: number;
  firstSeenAt: string;
  lastAttemptAt: string;
  status: 'pending_retry' | 'deferred' | 'attention' | 'expired';
  parserVersion?: number;
  internalDateMs?: number;
  nextEligibleAt?: string;
};

export type GmailSyncResult = {
  windowKind?: GmailSyncWindowKind;
  windowStartAt?: string | null;
  windowEndAt?: string | null;
  discoveredMessages: number;
  checkedMessages: number;
  fullMessagesFetched?: number;
  nonBankSendersSkipped: number;
  inlineImagesIgnored: number;
  attachmentsSkipped: number;
  filterRejectedMessages: number;
  parserSkippedMessages: number;
  failedMessages: number;
  retryPendingMessages: number;
  deferredMessages?: number;
  expiredMessages?: number;
  attentionMessages: number;
  permanentlyDeletedSkipped: number;
  normalPages?: number;
  normalQueryMatches?: number;
  normalUniqueIds?: number;
  retryIdsSelected?: number;
  retryFetchSuccesses?: number;
  retryFetchFailures?: number;
  outsideSevenDayWindow?: number;
  partial: boolean;
  parsedMessages?: number;
  parsedTransactions: number;
  insertedTransactions: number;
  duplicateTransactions: number;
  completedAt: string;
};

type SyncSlot = {
  connectionId: string;
  mode: GmailSyncMode;
  promise: Promise<GmailSyncResult>;
};

let activeSync: SyncSlot | null = null;
let queuedSync: SyncSlot | null = null;

export class GmailSyncBusyError extends Error {
  constructor() {
    super('Gmail synchronization is already running.');
    this.name = 'GmailSyncBusyError';
  }
}

function startActiveSync(
  db: DbClient,
  config: GoogleOAuthConfig,
  connectionId: string,
  mode: GmailSyncMode,
  options?: GmailSyncExecutionOptions,
): Promise<GmailSyncResult> {
  const operation = performGmailSyncWithRetries(db, config, connectionId, mode, options);
  activeSync = { connectionId, mode, promise: operation };
  void operation.then(
    () => {
      if (activeSync?.promise === operation) activeSync = null;
    },
    () => {
      if (activeSync?.promise === operation) activeSync = null;
    },
  );
  return operation;
}

export type GmailSyncExecutionOptions = {
  workRequestId?: string;
  cycleId?: string;
  managedByWorkManager?: boolean;
};

function shouldDeliverNotificationNow(mode: GmailSyncMode, managedByWorkManager: boolean): boolean {
  if (mode === 'automatic') return true;
  return managedByWorkManager || AppState.currentState !== 'active';
}

async function performGmailSyncWithRetries(
  db: DbClient,
  config: GoogleOAuthConfig,
  connectionId: string,
  mode: GmailSyncMode,
  options?: GmailSyncExecutionOptions,
): Promise<GmailSyncResult> {
  const managedByWorkManager = Boolean(options?.managedByWorkManager);
  const cycleId = options?.cycleId ?? createId();
  const showNotifications =
    shouldDeliverNotificationNow(mode, managedByWorkManager) && (await getEmailDetectionEnabled());
  let startedNotificationShown = false;

  for (let attempt = 1; attempt <= GMAIL_MAX_CYCLE_ATTEMPTS; attempt += 1) {
    const isFinalAttempt = attempt >= GMAIL_MAX_CYCLE_ATTEMPTS;

    if (showNotifications) {
      await notifyGmailSyncStarted(db, attempt, GMAIL_MAX_CYCLE_ATTEMPTS);
      startedNotificationShown = true;
    }

    await updateGmailSyncState((current) => {
      if (!current.account || current.connectionId !== connectionId) return current;
      return {
        ...current,
        currentCycleId: cycleId,
        currentAttempt: attempt,
      };
    }).catch(() => undefined);

    try {
      const result = await performGmailSync(db, config, connectionId, mode, {
        suppressFailureNotification: !isFinalAttempt,
        managedByWorkManager,
        workRequestId: options?.workRequestId,
        cycleId,
        attempt,
        isFinalAttempt,
      });

      if (!result.partial) {
        if (showNotifications) {
          if (await getEmailDetectionEnabled()) {
            await notifyGmailSyncCompleted(db, `${cycleId}:success`, result.insertedTransactions, {
              checkedMessages: result.checkedMessages,
              duplicateCount: result.duplicateTransactions,
              attentionCount: result.attentionMessages,
              failedParseCount: result.parserSkippedMessages + result.attentionMessages,
              partial: false,
            });
          } else if (startedNotificationShown) {
            await dismissGmailSyncNotification();
          }
        }
        return result;
      }

      const postAttemptState = await getGmailSyncState();
      const isTransientPartial =
        postAttemptState.lastErrorCategory === 'network' ||
        postAttemptState.lastErrorCategory === 'rate_limit' ||
        postAttemptState.lastErrorCategory === 'server';

      if (!isTransientPartial || isFinalAttempt) {
        if (showNotifications && (await getEmailDetectionEnabled())) {
          await notifyGmailSyncCompleted(db, `${cycleId}:partial`, result.insertedTransactions, {
            checkedMessages: result.checkedMessages,
            duplicateCount: result.duplicateTransactions,
            attentionCount: result.attentionMessages,
            failedParseCount:
              result.failedMessages + result.retryPendingMessages + result.attentionMessages,
            partial: true,
          });
        }
        return result;
      }

      const delayMs = GMAIL_CYCLE_RETRY_DELAYS_MS[attempt - 1] ?? 20_000;
      await waitBeforeRetry(delayMs);
      const latestState = await getGmailSyncState();
      if (
        !latestState.account ||
        latestState.connectionId !== connectionId ||
        !(await getEmailDetectionEnabled())
      ) {
        if (startedNotificationShown) await dismissGmailSyncNotification();
        return result;
      }
    } catch (cause) {
      const retryable = isRetryableGmailSyncError(cause);
      if (!retryable || isFinalAttempt) {
        if (showNotifications && (await getEmailDetectionEnabled())) {
          const errorCategory = classifySyncError(cause);
          const reason = cause instanceof Error && cause.message ? cause.message : errorCategory;
          await notifyGmailSyncFailure(db, `${cycleId}:failed`, {
            reason,
            networkRetriesExhausted: errorCategory === 'network',
          });
        } else if (startedNotificationShown && !retryable) {
          await dismissGmailSyncNotification();
        }
        throw cause;
      }

      const delayMs = GMAIL_CYCLE_RETRY_DELAYS_MS[attempt - 1] ?? 20_000;
      await waitBeforeRetry(delayMs);
      const latestState = await getGmailSyncState();
      if (
        !latestState.account ||
        latestState.connectionId !== connectionId ||
        !(await getEmailDetectionEnabled())
      ) {
        if (startedNotificationShown) await dismissGmailSyncNotification();
        throw cause;
      }
    }
  }

  throw new Error('Gmail sync cycle exceeded maximum retry attempts.');
}

function waitBeforeRetry(delayMs: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, delayMs);
  });
}

function isRetryableNetworkError(cause: unknown): boolean {
  if (cause instanceof GoogleReauthorizationRequiredError || cause instanceof GmailSyncBusyError) {
    return false;
  }
  if (cause instanceof GoogleApiError) {
    return cause.category === 'network';
  }
  if (!cause || typeof cause !== 'object') return false;
  const record = cause as { code?: unknown; name?: unknown; message?: unknown };
  const code = typeof record.code === 'string' ? record.code.toUpperCase() : '';
  const name = typeof record.name === 'string' ? record.name : '';
  const message = typeof record.message === 'string' ? record.message : '';

  // Never retry database, SQLite, constraint, or validation errors.
  if (
    code.startsWith('SQLITE') ||
    code.startsWith('DATABASE_') ||
    name === 'SqlCipherRollbackError' ||
    name === 'ValidationError' ||
    /unique\s+constraint|sqlite_|database\s+(?:operation|sql|is\s+locked)/i.test(message)
  ) {
    return false;
  }

  return /network\s+request\s+failed|network\s+error|failed\s+to\s+fetch|timeout|timed\s+out|etimedout|econnreset|econnrefused|enotfound|ehostunreach|dns|connection\s+reset|connection\s+refused|connection\s+aborted|offline|no\s+internet/i.test(
    `${code} ${message}`,
  );
}

export function isRetryableGmailSyncError(cause: unknown): boolean {
  if (cause instanceof GoogleReauthorizationRequiredError || cause instanceof GmailSyncBusyError) {
    return false;
  }
  if (cause instanceof GoogleApiError) {
    return (
      cause.retryable ||
      cause.category === 'network' ||
      cause.category === 'rate_limit' ||
      cause.category === 'server'
    );
  }
  return isRetryableNetworkError(cause);
}

export async function clearOrphanedGmailSyncLock(db: DbClient): Promise<boolean> {
  if (activeSync) return false;
  let cleared = false;
  try {
    await db.withExclusiveTransaction(async (transactionDb) => {
      const lock = await transactionDb.get<{ value: string }>(
        'SELECT value FROM app_operational_state WHERE key = ?',
        [GMAIL_SYNC_LOCK_KEY],
      );
      if (!lock) return;
      await transactionDb.run('DELETE FROM app_operational_state WHERE key = ?', [
        GMAIL_SYNC_LOCK_KEY,
      ]);
      cleared = true;
    });
  } catch {
    // Ignore orphan lock cleanup failures.
  }
  return cleared;
}

export async function reconcileGmailSyncState(db?: DbClient): Promise<GmailSyncState> {
  const initialState = await getGmailSyncState();
  if (!initialState.account) return initialState;

  let workStatus: GmailWorkStatus | null = null;
  try {
    workStatus = await getGmailSyncWorkStatus();
  } catch {
    workStatus = null;
  }

  // If WorkManager reports the unique job is actively RUNNING, ENQUEUED, or BLOCKED,
  // re-evaluate against the latest persisted state inside updateGmailSyncState() so a
  // terminal result written by the worker during the async bridge call is never overwritten.
  if (
    workStatus?.exists &&
    (workStatus.state === 'RUNNING' ||
      workStatus.state === 'ENQUEUED' ||
      workStatus.state === 'BLOCKED')
  ) {
    const targetStatus = workStatus.state === 'RUNNING' ? 'running' : 'queued';
    return updateGmailSyncState((current) => {
      if (!current.account) return current;
      // Preserve a terminal result already persisted for this exact workRequestId.
      if (
        workStatus.workRequestId &&
        current.lastResult?.workRequestId === workStatus.workRequestId &&
        (current.status === 'completed' ||
          current.status === 'failed' ||
          current.status === 'cancelled' ||
          current.status === 'reconnect_required')
      ) {
        return current;
      }
      // Never let a stale ENQUEUED/BLOCKED snapshot regress a newer running attempt.
      if (
        workStatus.workRequestId &&
        current.workRequestId &&
        current.workRequestId !== workStatus.workRequestId &&
        current.status === 'running' &&
        targetStatus === 'queued'
      ) {
        return current;
      }
      const nextWorkRequestId = workStatus.workRequestId ?? current.workRequestId ?? null;
      const nextMode = workStatus.mode ?? current.lastMode ?? null;
      const nextActiveSyncId = targetStatus === 'queued' ? null : current.activeSyncId;
      if (
        current.status === targetStatus &&
        current.workRequestId === nextWorkRequestId &&
        current.lastMode === nextMode &&
        current.activeSyncId === nextActiveSyncId
      ) {
        return current;
      }
      return {
        ...current,
        status: targetStatus,
        workRequestId: nextWorkRequestId,
        lastMode: nextMode,
        activeSyncId: nextActiveSyncId,
      };
    });
  }

  // Otherwise, WorkManager has no active job. If no in-process JS sync is active either,
  // clear any orphaned SQLite lock and recover any stale queued/running state safely.
  if (!activeSync) {
    if (db) {
      await clearOrphanedGmailSyncLock(db);
    }
    return updateGmailSyncState((current) => {
      if (!current.account) return current;
      if (current.status !== 'running' && current.status !== 'queued') {
        return current;
      }
      // Do not apply an older WorkManager terminal status to a newer attempt.
      if (
        workStatus?.workRequestId &&
        current.workRequestId &&
        current.workRequestId !== workStatus.workRequestId
      ) {
        return current;
      }
      if (workStatus?.state === 'SUCCEEDED') {
        const hasMatchingResult =
          Boolean(workStatus.workRequestId) &&
          current.lastResult?.workRequestId === workStatus.workRequestId;
        if (hasMatchingResult) {
          return {
            ...current,
            status: 'completed',
            activeSyncId: null,
            lastErrorCategory: null,
          };
        }
        // Conservative recovery: do not invent a successful result without matching lastResult.
        return {
          ...current,
          status: 'failed',
          activeSyncId: null,
          lastAttemptAt: pickLaterIsoTimestamp(current.lastAttemptAt, new Date().toISOString()),
          lastErrorCategory: current.lastErrorCategory ?? 'api',
        };
      }
      const recoveredStatus = workStatus?.state === 'CANCELLED' ? 'cancelled' : 'failed';
      return {
        ...current,
        status: recoveredStatus,
        activeSyncId: null,
        lastAttemptAt: pickLaterIsoTimestamp(current.lastAttemptAt, new Date().toISOString()),
        lastErrorCategory:
          recoveredStatus === 'cancelled' ? null : (current.lastErrorCategory ?? 'api'),
      };
    });
  }

  return getGmailSyncState();
}

export function synchronizeGmailTransactions(
  db: DbClient,
  config: GoogleOAuthConfig,
  mode: GmailSyncMode = 'automatic',
  options?: GmailSyncExecutionOptions,
): Promise<GmailSyncResult> {
  return getGmailSyncState().then((state) => {
    if (!state.account || !state.connectionId) {
      throw new Error('Connect Gmail before synchronizing transaction emails.');
    }

    const connectionId = state.connectionId;
    if (activeSync?.connectionId === connectionId && activeSync.mode === mode) {
      return activeSync.promise;
    }
    if (queuedSync?.connectionId === connectionId && queuedSync.mode === mode) {
      return queuedSync.promise;
    }
    if (!activeSync) {
      return startActiveSync(db, config, connectionId, mode, options);
    }

    const waitFor = queuedSync?.promise ?? activeSync.promise;
    const queuedOperation = waitFor
      .catch(() => undefined)
      .then(async () => {
        try {
          const latestState = await getGmailSyncState();
          if (!latestState.account || latestState.connectionId !== connectionId) {
            throw new Error('Gmail was disconnected before queued synchronization started.');
          }
          if (activeSync) {
            if (queuedSync?.promise === queuedOperation) queuedSync = null;
            return synchronizeGmailTransactions(db, config, mode, options);
          }
          const operation = startActiveSync(db, config, connectionId, mode, options);
          if (queuedSync?.promise === queuedOperation) queuedSync = null;
          return operation;
        } catch (cause) {
          if (queuedSync?.promise === queuedOperation) queuedSync = null;
          throw cause;
        }
      });
    queuedSync = { connectionId, mode, promise: queuedOperation };
    void queuedOperation.then(
      () => {
        if (queuedSync?.promise === queuedOperation) queuedSync = null;
      },
      () => {
        if (queuedSync?.promise === queuedOperation) queuedSync = null;
      },
    );
    return queuedOperation;
  });
}

export function isGmailSyncDue(state: GmailSyncState, now = Date.now()): boolean {
  if (!state.account || state.status === 'reconnect_required') return false;
  if (state.detectionEnabled === false) return false;
  // Never start a duplicate sync while one is already queued or running.
  if (state.status === 'running' || state.status === 'queued') return false;
  const intervalMs = normalizeGmailSyncIntervalHours(state.syncIntervalHours) * 60 * 60_000;
  // Cycle-anchored scheduling: always evaluate against lastCycleCompletedAt (never checkpointAt).
  const cycleAnchorIso = state.lastCycleCompletedAt ?? null;
  if (cycleAnchorIso) {
    const anchorMs = Date.parse(cycleAnchorIso);
    if (Number.isFinite(anchorMs)) {
      if (anchorMs > now) {
        // Clock rolled back past the persisted cycle anchor: do not trigger an immediate
        // retry loop; let recovery re-anchor scheduling to now + intervalHours.
        return false;
      }
      return now - anchorMs >= intervalMs;
    }
  }
  // If a prior cycle failed/cancelled before a cycle completion timestamp was recorded,
  // avoid retrying on app open until the next interval elapses, then allow retry.
  if ((state.status === 'failed' || state.status === 'cancelled') && state.lastAttemptAt) {
    const lastAttemptAt = Date.parse(state.lastAttemptAt);
    if (Number.isFinite(lastAttemptAt) && lastAttemptAt <= now) {
      return now - lastAttemptAt >= intervalMs;
    }
  }
  // On a newly connected account without a prior cycle completion timestamp,
  // require a valid nextScheduledAt that has elapsed so missing/corrupt state
  // never triggers an immediate sync on login or app resume.
  const nextScheduledIso = state.nextScheduledAt ?? null;
  if (nextScheduledIso) {
    const nextMs = Date.parse(nextScheduledIso);
    if (Number.isFinite(nextMs)) {
      return now >= nextMs;
    }
  }
  return false;
}

function matchSharedCustomRule(
  rules: readonly CustomSmsRule[],
  categoriesById: ReadonlyMap<string, { kind: string; isArchived: boolean }>,
  transactionType: string,
  merchant: string | null,
  searchableText: string,
): string | null {
  const categoryKind =
    transactionType === 'income'
      ? 'income'
      : transactionType === 'expense' || transactionType === 'refund'
        ? 'expense'
        : null;
  if (!categoryKind) return null;
  const normalizedMerchant = (merchant ?? '').trim().toLowerCase();
  const normalizedText = searchableText.toLowerCase();
  for (const rule of rules) {
    if (!rule.isEnabled) continue;
    if (rule.transactionType !== 'any' && rule.transactionType !== transactionType) continue;
    const category = categoriesById.get(rule.categoryId);
    if (!category || category.isArchived || category.kind !== categoryKind) continue;
    const keyword = rule.keyword.trim().toLowerCase();
    if (!keyword) continue;
    const target =
      rule.matchType === 'contains' ? normalizedText : normalizedMerchant || normalizedText;
    const matched =
      rule.matchType === 'exact'
        ? target === keyword
        : rule.matchType === 'starts_with'
          ? target.startsWith(keyword)
          : rule.matchType === 'ends_with'
            ? target.endsWith(keyword)
            : target.includes(keyword);
    if (matched) return rule.categoryId;
  }
  return null;
}

async function performGmailSync(
  db: DbClient,
  config: GoogleOAuthConfig,
  connectionId: string,
  mode: GmailSyncMode,
  options?: {
    suppressFailureNotification?: boolean;
    managedByWorkManager?: boolean;
    workRequestId?: string;
    cycleId?: string;
    attempt?: number;
    isFinalAttempt?: boolean;
  },
): Promise<GmailSyncResult> {
  const ownerId = options?.cycleId ?? createId();
  if (!(await acquireGmailSyncLock(db, ownerId))) throw new GmailSyncBusyError();
  const startedAt = Date.now();
  const startedAtIso = new Date(startedAt).toISOString();
  let searchWindow: { startTime: number; endTime: number; kind: GmailSyncWindowKind } = {
    startTime: Math.max(0, startedAt - GMAIL_MAX_LOOKBACK_MS),
    endTime: startedAt,
    kind: mode === 'manual' ? 'rolling_7_days' : 'incremental',
  };
  const result = {
    windowKind: searchWindow.kind,
    windowStartAt: new Date(searchWindow.startTime).toISOString(),
    windowEndAt: new Date(searchWindow.endTime).toISOString(),
    discoveredMessages: 0,
    checkedMessages: 0,
    fullMessagesFetched: 0,
    nonBankSendersSkipped: 0,
    inlineImagesIgnored: 0,
    attachmentsSkipped: 0,
    filterRejectedMessages: 0,
    parserSkippedMessages: 0,
    failedMessages: 0,
    retryPendingMessages: 0,
    deferredMessages: 0,
    expiredMessages: 0,
    attentionMessages: 0,
    permanentlyDeletedSkipped: 0,
    normalPages: 0,
    normalQueryMatches: 0,
    normalUniqueIds: 0,
    retryIdsSelected: 0,
    retryFetchSuccesses: 0,
    retryFetchFailures: 0,
    outsideSevenDayWindow: 0,
    partial: false,
    parsedMessages: 0,
    parsedTransactions: 0,
    insertedTransactions: 0,
    duplicateTransactions: 0,
  };
  try {
    const state = await getGmailSyncState();
    if (!state.account || state.connectionId !== connectionId) {
      throw new Error('Gmail was disconnected during synchronization; no checkpoint was saved.');
    }
    const emailDetectionOn = await getEmailDetectionEnabled();
    if (!emailDetectionOn) {
      return {
        discoveredMessages: 0,
        checkedMessages: 0,
        fullMessagesFetched: 0,
        nonBankSendersSkipped: 0,
        inlineImagesIgnored: 0,
        attachmentsSkipped: 0,
        filterRejectedMessages: 0,
        parserSkippedMessages: 0,
        failedMessages: 0,
        retryPendingMessages: 0,
        attentionMessages: 0,
        permanentlyDeletedSkipped: 0,
        partial: false,
        parsedMessages: 0,
        parsedTransactions: 0,
        insertedTransactions: 0,
        duplicateTransactions: 0,
        completedAt: new Date().toISOString(),
      };
    }
    const cutoffMs = Math.max(0, startedAt - GMAIL_MAX_LOOKBACK_MS);
    searchWindow = resolveSyncSearchWindow(state, mode, startedAt);
    const windowStartIso = new Date(searchWindow.startTime).toISOString();
    const windowEndIso = new Date(searchWindow.endTime).toISOString();
    result.windowKind = searchWindow.kind;
    result.windowStartAt = windowStartIso;
    result.windowEndAt = windowEndIso;
    const syncIntervalMs =
      normalizeGmailSyncIntervalHours(await getGmailSyncIntervalHours()) * 60 * 60_000;
    await saveGmailSyncState({
      ...state,
      status: 'running',
      activeSyncId: ownerId,
      workRequestId: options?.workRequestId ?? state.workRequestId ?? null,
      lastMode: mode,
      lastAttemptAt: startedAtIso,
      lastErrorCategory: null,
    });

    let firstTransientErrorCategory: GmailSyncErrorCategory | null = null;
    const afterEpochSeconds = Math.max(0, Math.floor(searchWindow.startTime / 1000));
    let pageToken: string | undefined;
    const api = new GmailApi(new GoogleApiClient(new GoogleTokenManager(config, 'gmail'), 'gmail'));
    const accounts = await listAccounts(db, false);
    const defaultAccountRow = await db.get<{ value: string }>(
      'SELECT value FROM app_settings WHERE key = ?',
      ['default_account_id'],
    );
    const defaultAccountId = defaultAccountRow?.value?.trim() || null;
    const defaultCreditCardRow = await db.get<{ value: string }>(
      'SELECT value FROM app_settings WHERE key = ?',
      ['default_credit_card_id'],
    );
    const defaultCreditCardId = defaultCreditCardRow?.value?.trim() || null;
    const categories = await listCategories(db, undefined, true);
    const categoriesById = new Map(
      categories.map((category) => [
        category.id,
        { kind: category.kind, isArchived: category.isArchived },
      ]),
    );
    const rulesEnabledRow = await db.get<{ value: string }>(
      'SELECT value FROM app_settings WHERE key = ?',
      ['custom_sms_rules_enabled'],
    );
    const customRules = rulesEnabledRow?.value === '1' ? await listCustomSmsRules(db) : [];
    await pruneExpiredGmailRetryState(db, startedAt);
    const retryState = await loadMessageRetryState(db, connectionId);
    const seenMessageIds = new Set<string>();

    const processMessageId = async (
      messageId: string,
      origin: 'normal' | 'retry',
    ): Promise<void> => {
      if (!messageId || seenMessageIds.has(messageId)) return;
      seenMessageIds.add(messageId);
      result.discoveredMessages += 1;
      if (origin === 'normal') {
        result.normalUniqueIds += 1;
      }

      const existingRetryEntry = retryState.get(messageId);
      if (existingRetryEntry && isRetryEntryExpired(existingRetryEntry, cutoffMs)) {
        result.outsideSevenDayWindow += 1;
        retryState.delete(messageId);
        return;
      }
      if (
        existingRetryEntry?.status === 'deferred' &&
        !isDeferredEntryEligible(existingRetryEntry, startedAt, syncIntervalMs)
      ) {
        return;
      }

      let metadata: GmailMessage | null;
      try {
        metadata = await loadMetadataOrSkip(api, messageId);
      } catch (cause) {
        if (isPerMessageRetryableError(cause)) {
          if (origin === 'retry') result.retryFetchFailures += 1;
          result.failedMessages += 1;
          recordRetryableMessage(
            retryState,
            messageId,
            'transient_api',
            startedAt,
            startedAtIso,
            existingRetryEntry?.internalDateMs,
            syncIntervalMs,
          );
          firstTransientErrorCategory = firstTransientErrorCategory ?? classifySyncError(cause);
          return;
        }
        throw cause;
      }
      if (!metadata) {
        result.permanentlyDeletedSkipped += 1;
        retryState.delete(messageId);
        return;
      }
      const metadataInternalDateMs = parseMessageInternalDate(metadata);
      if (!isInScope(metadata, cutoffMs, startedAt)) {
        result.outsideSevenDayWindow += 1;
        if (existingRetryEntry) {
          if (metadataInternalDateMs !== undefined && metadataInternalDateMs < cutoffMs) {
            retryState.delete(messageId);
          } else {
            retryState.set(existingRetryEntry.messageId, {
              ...existingRetryEntry,
              status: existingRetryEntry.reason === 'transient_api' ? 'expired' : 'attention',
              nextEligibleAt: undefined,
            });
          }
        }
        return;
      }
      result.checkedMessages += 1;

      const sender = decodeMimeHeader(gmailHeader(metadata, 'From'));
      const subject = decodeMimeHeader(gmailHeader(metadata, 'Subject'));
      // Strictly validate actual sender email domain before fetching full message contents.
      const senderInstitution = identifyGmailInstitution(sender);
      if (!senderInstitution) {
        if (origin === 'retry') result.retryFetchSuccesses += 1;
        result.nonBankSendersSkipped += 1;
        retryState.delete(messageId);
        return;
      }
      if (!isLikelyGmailTransactionEmail(sender, subject)) {
        if (origin === 'retry') result.retryFetchSuccesses += 1;
        result.filterRejectedMessages += 1;
        if (isConfirmedNonTransactionGmailEmail(sender, subject)) {
          retryState.delete(messageId);
        } else {
          recordRetryableMessage(
            retryState,
            messageId,
            'subject_filtered',
            startedAt,
            startedAtIso,
            metadataInternalDateMs,
          );
        }
        return;
      }

      let fullMessage: GmailMessage | null;
      try {
        fullMessage = await loadFullMessageOrSkip(api, messageId);
      } catch (cause) {
        if (isPerMessageRetryableError(cause)) {
          if (origin === 'retry') result.retryFetchFailures += 1;
          result.failedMessages += 1;
          recordRetryableMessage(
            retryState,
            messageId,
            'transient_api',
            startedAt,
            startedAtIso,
            metadataInternalDateMs,
            syncIntervalMs,
          );
          firstTransientErrorCategory = firstTransientErrorCategory ?? classifySyncError(cause);
          return;
        }
        throw cause;
      }
      if (!fullMessage) {
        result.permanentlyDeletedSkipped += 1;
        retryState.delete(messageId);
        return;
      }
      const fullInternalDateMs = parseMessageInternalDate(fullMessage) ?? metadataInternalDateMs;
      if (!isInScope(fullMessage, cutoffMs, startedAt)) {
        result.outsideSevenDayWindow += 1;
        if (existingRetryEntry) {
          if (fullInternalDateMs !== undefined && fullInternalDateMs < cutoffMs) {
            retryState.delete(messageId);
          } else {
            retryState.set(messageId, {
              ...existingRetryEntry,
              status: existingRetryEntry.reason === 'transient_api' ? 'expired' : 'attention',
              nextEligibleAt: undefined,
            });
          }
        }
        return;
      }
      if (origin === 'retry') result.retryFetchSuccesses += 1;
      result.fullMessagesFetched += 1;
      result.inlineImagesIgnored += countInlineImages(fullMessage);
      if (hasAttachmentOrNonTextPart(fullMessage)) {
        result.attachmentsSkipped += 1;
        recordRetryableMessage(
          retryState,
          messageId,
          'attachment_or_mime',
          startedAt,
          startedAtIso,
          fullInternalDateMs,
        );
        return;
      }
      if (hasUnboundedOrOversizedText(fullMessage)) {
        result.parserSkippedMessages += 1;
        recordRetryableMessage(
          retryState,
          messageId,
          'oversized_or_no_text',
          startedAt,
          startedAtIso,
          fullInternalDateMs,
        );
        return;
      }

      const body = extractEmailMessageText(fullMessage.payload, GMAIL_BODY_MAX_BYTES);
      if (!body) {
        result.parserSkippedMessages += 1;
        recordRetryableMessage(
          retryState,
          messageId,
          'empty_body',
          startedAt,
          startedAtIso,
          fullInternalDateMs,
        );
        return;
      }
      if (!isLikelyGmailTransactionEmail(sender, subject, body)) {
        result.filterRejectedMessages += 1;
        if (isConfirmedNonTransactionGmailEmail(sender, subject, body)) {
          retryState.delete(messageId);
        } else {
          recordRetryableMessage(
            retryState,
            messageId,
            'subject_filtered',
            startedAt,
            startedAtIso,
            fullInternalDateMs,
          );
        }
        return;
      }
      const institutionCode = senderInstitution;
      const searchableText = `${sender}\n${subject}\n${body}`;
      const transactions = parseGmailTransactions(
        searchableText,
        Number(metadata.internalDate),
        institutionCode,
      );
      if (transactions.length === 0) {
        result.parserSkippedMessages += 1;
        recordRetryableMessage(
          retryState,
          messageId,
          'unparsed',
          startedAt,
          startedAtIso,
          fullInternalDateMs,
        );
        return;
      }

      result.parsedMessages += 1;

      for (const transaction of transactions) {
        await ensureGmailSyncStillOwned(connectionId, ownerId);
        result.parsedTransactions += 1;
        const accountMatch = matchGmailTransactionAccounts(accounts, transaction, searchableText, {
          defaultAccountId,
          defaultCreditCardId,
        });
        const fingerprint = await fingerprintEmailOccurrence(messageId, transaction.occurrence);
        let insertion: CreatePendingTransactionResult;
        try {
          insertion = await createPendingTransaction(db, {
            id: `gmail-${fingerprint.slice(6, 30)}`,
            source: GMAIL_PENDING_SOURCE,
            fingerprint,
            type: transaction.type,
            amountPaise: transaction.amountPaise,
            localDate: transaction.localDate,
            localTime: transaction.localTime,
            merchant: transaction.merchant,
            paymentMethod: transaction.paymentMethod,
            categoryId: matchSharedCustomRule(
              customRules,
              categoriesById,
              transaction.type,
              transaction.merchant,
              searchableText,
            ),
            accountId: accountMatch.accountId,
            counterpartyAccountId: accountMatch.counterpartyAccountId,
            linkedTransactionId: null,
            referenceId: transaction.referenceId,
            maskedAccount: transaction.maskedAccount,
            institutionCode: transaction.institutionCode,
            confidence: Math.max(0, Math.min(100, Math.round(transaction.confidence ?? 0))),
          });
        } catch (insertCause) {
          throw insertCause;
        }
        if (insertion.outcome === 'duplicate') {
          result.duplicateTransactions += 1;
        } else {
          result.insertedTransactions += 1;
        }
      }
      retryState.delete(messageId);
    };

    // Automatically delete every retry entry at or older than the 7-day retention cutoff,
    // regardless of status (pending_retry, deferred, attention, expired).
    const reconcileExpiredRetryEntries = () => {
      for (const [id, entry] of retryState.entries()) {
        if (isRetryEntryExpired(entry, cutoffMs)) {
          retryState.delete(id);
        }
      }
    };
    reconcileExpiredRetryEntries();

    // Re-queue eligible attention entries whose parserVersion predates the current parser so
    // parser improvements recover still-in-window (< 7 day) bank emails.
    for (const [id, entry] of retryState.entries()) {
      const entryVersion = typeof entry.parserVersion === 'number' ? entry.parserVersion : 0;
      if (entry.status === 'attention' && entryVersion < GMAIL_PARSER_VERSION) {
        retryState.set(id, {
          ...entry,
          attempts: 0,
          status: 'pending_retry',
          parserVersion: GMAIL_PARSER_VERSION,
        });
      } else if (
        entry.status === 'deferred' &&
        isDeferredEntryEligible(entry, startedAt, syncIntervalMs)
      ) {
        // A transiently failed message deferred from a previous batch gets a fresh 3-attempt
        // retry cycle only once its persisted nextEligibleAt timestamp has been reached,
        // and only while it remains within the 7-day cutoff.
        const { nextEligibleAt: _clearedEligibility, ...entryWithoutEligibility } = entry;
        retryState.set(id, {
          ...entryWithoutEligibility,
          attempts: 0,
          status: 'pending_retry',
        });
      }
    }

    // Retry previously pending eligible bank emails directly by ID so they are never lost after a checkpoint update.
    // On manual sync, also allow explicit reprocessing of unresolved in-window attention entries.
    const directRetryIds = [...retryState.values()]
      .filter(
        (entry) =>
          entry.status === 'pending_retry' || (mode === 'manual' && entry.status === 'attention'),
      )
      .map((entry) => entry.messageId);
    result.retryIdsSelected = directRetryIds.length;
    for (const messageId of directRetryIds) {
      await processMessageId(messageId, 'retry');
    }

    do {
      const page = await api.listMessages(afterEpochSeconds, pageToken);
      result.normalPages += 1;
      const refs = page.messages ?? [];
      result.normalQueryMatches += refs.length;
      for (const reference of refs) {
        if (!reference.id) continue;
        await processMessageId(reference.id, 'normal');
      }
      pageToken = page.nextPageToken;
    } while (pageToken);

    // Final expiry pass before persisting retry state and counting outstanding entries.
    reconcileExpiredRetryEntries();

    // Persist retry state durably BEFORE advancing checkpoint, and compute counts from persisted state.
    const persistedRetryEntries = await saveMessageRetryState(db, connectionId, retryState);
    for (const entry of persistedRetryEntries) {
      if (entry.status === 'pending_retry') result.retryPendingMessages += 1;
      else if (entry.status === 'deferred')
        result.deferredMessages = (result.deferredMessages ?? 0) + 1;
      else if (entry.status === 'expired')
        result.expiredMessages = (result.expiredMessages ?? 0) + 1;
      else if (entry.status === 'attention') result.attentionMessages += 1;
    }

    const currentState = await getGmailSyncState();
    if (currentState.connectionId !== connectionId || currentState.activeSyncId !== ownerId) {
      throw new Error('Gmail was disconnected during synchronization; no checkpoint was saved.');
    }
    result.partial = result.failedMessages > 0 || result.retryPendingMessages > 0;
    const completedAt = new Date().toISOString();
    const completedAtMs = Date.parse(completedAt);
    const nextScheduledAtIso = new Date(completedAtMs + syncIntervalMs).toISOString();
    // Safe-to-advance rule: we only reach this point AFTER every successful
    // pending-transaction insert AND saveMessageRetryState() have committed durably.
    // Any DB/insertion/retry-state persistence error throws into catch(), leaving
    // checkpointAt and lastSuccessfulAt unchanged.
    const safeToAdvanceCheckpoint = true;
    const nextCheckpointAt = safeToAdvanceCheckpoint
      ? pickLaterIsoTimestamp(currentState.checkpointAt, startedAtIso)
      : currentState.checkpointAt;
    const nextLastSuccessfulAt = safeToAdvanceCheckpoint
      ? pickLaterIsoTimestamp(currentState.lastSuccessfulAt, completedAt)
      : currentState.lastSuccessfulAt;
    const partialErrorCategory: GmailSyncErrorCategory | null =
      result.failedMessages > 0
        ? ((firstTransientErrorCategory as GmailSyncErrorCategory | null) ?? 'api')
        : null;
    const summary: GmailSyncSummary = {
      workRequestId: options?.workRequestId ?? currentState.workRequestId ?? null,
      mode,
      status: result.partial ? 'partial' : 'completed',
      windowKind: result.windowKind,
      windowStartAt: result.windowStartAt,
      windowEndAt: result.windowEndAt,
      discoveredMessages: result.discoveredMessages,
      checkedMessages: result.checkedMessages,
      fullMessagesFetched: result.fullMessagesFetched,
      normalPages: result.normalPages,
      normalQueryMatches: result.normalQueryMatches,
      normalUniqueIds: result.normalUniqueIds,
      retryIdsSelected: result.retryIdsSelected,
      retryFetchSuccesses: result.retryFetchSuccesses,
      retryFetchFailures: result.retryFetchFailures,
      outsideSevenDayWindow: result.outsideSevenDayWindow,
      nonBankSendersSkipped: result.nonBankSendersSkipped,
      inlineImagesIgnored: result.inlineImagesIgnored,
      filterRejectedMessages: result.filterRejectedMessages,
      attachmentsSkipped: result.attachmentsSkipped,
      parserSkippedMessages: result.parserSkippedMessages,
      permanentlyDeletedSkipped: result.permanentlyDeletedSkipped,
      parsedMessages: result.parsedMessages,
      parsedTransactions: result.parsedTransactions,
      insertedTransactions: result.insertedTransactions,
      duplicateTransactions: result.duplicateTransactions,
      failedMessages: result.failedMessages,
      retryPendingMessages: result.retryPendingMessages,
      deferredMessages: result.deferredMessages ?? 0,
      expiredMessages: result.expiredMessages ?? 0,
      attentionMessages: result.attentionMessages,
      partial: result.partial,
      completedAt,
    };
    let committedAccountId: string | null = null;
    await updateGmailSyncState((latest) => {
      if (latest.connectionId !== connectionId || latest.activeSyncId !== ownerId) {
        return latest;
      }
      committedAccountId = latest.account?.id ?? null;
      const nextPendingManual =
        mode === 'manual' && summary.workRequestId
          ? upsertPendingManualResult(latest.pendingManualResults, summary)
          : (latest.pendingManualResults ?? []);
      return {
        ...latest,
        // Mail-fetch checkpoint (separate from cycle completion anchor).
        checkpointAt: nextCheckpointAt,
        lastSuccessfulAt: nextLastSuccessfulAt,
        lastAttemptAt: startedAtIso,
        // Cycle-completion anchor advances after success and partial completion.
        lastCycleCompletedAt: completedAt,
        lastCycleOutcome: result.partial ? 'partial' : 'completed',
        nextScheduledAt: nextScheduledAtIso,
        currentCycleId: null,
        currentAttempt: options?.attempt ?? 1,
        status: result.partial ? 'failed' : 'completed',
        activeSyncId: null,
        lastErrorCategory: result.partial ? partialErrorCategory : null,
        lastResult: pickLatestSyncResult(latest.lastResult, summary),
        pendingManualResults: nextPendingManual,
      };
    });
    if (committedAccountId) {
      await saveAccountGmailCheckpoint(committedAccountId, {
        checkpointAt: nextCheckpointAt,
        lastSuccessfulAt: nextLastSuccessfulAt,
        lastCycleCompletedAt: completedAt,
      });
    }
    return { ...result, completedAt };
  } catch (cause) {
    const errorCategory = classifySyncError(cause);
    const failedAtMs = Date.now();
    const failedAt = new Date(failedAtMs).toISOString();
    const syncIntervalMsForFailure =
      normalizeGmailSyncIntervalHours(
        await getGmailSyncIntervalHours().catch(() => DEFAULT_GMAIL_SYNC_INTERVAL_HOURS),
      ) *
      60 *
      60_000;
    const isFinal = options?.isFinalAttempt !== false;
    const isAuthError = errorCategory === 'authentication' || errorCategory === 'permission';
    await updateGmailSyncState((latest) => {
      if (latest.connectionId !== connectionId || latest.activeSyncId !== ownerId) {
        return latest;
      }
      const failedSummary: GmailSyncSummary = {
        workRequestId: options?.workRequestId ?? latest.workRequestId ?? null,
        mode,
        status: 'failed',
        windowKind: result.windowKind,
        windowStartAt: result.windowStartAt,
        windowEndAt: result.windowEndAt,
        discoveredMessages: result.discoveredMessages,
        checkedMessages: result.checkedMessages,
        fullMessagesFetched: result.fullMessagesFetched,
        normalPages: result.normalPages,
        normalQueryMatches: result.normalQueryMatches,
        normalUniqueIds: result.normalUniqueIds,
        retryIdsSelected: result.retryIdsSelected,
        retryFetchSuccesses: result.retryFetchSuccesses,
        retryFetchFailures: result.retryFetchFailures,
        outsideSevenDayWindow: result.outsideSevenDayWindow,
        nonBankSendersSkipped: result.nonBankSendersSkipped,
        inlineImagesIgnored: result.inlineImagesIgnored,
        filterRejectedMessages: result.filterRejectedMessages,
        attachmentsSkipped: result.attachmentsSkipped,
        parserSkippedMessages: result.parserSkippedMessages,
        permanentlyDeletedSkipped: result.permanentlyDeletedSkipped,
        parsedMessages: result.parsedMessages,
        parsedTransactions: result.parsedTransactions,
        insertedTransactions: result.insertedTransactions,
        duplicateTransactions: result.duplicateTransactions,
        failedMessages: result.failedMessages,
        retryPendingMessages: result.retryPendingMessages,
        deferredMessages: result.deferredMessages,
        expiredMessages: result.expiredMessages,
        attentionMessages: result.attentionMessages,
        partial: false,
        completedAt: failedAt,
      };
      const nextPendingManual =
        mode === 'manual' && failedSummary.workRequestId
          ? upsertPendingManualResult(latest.pendingManualResults, failedSummary)
          : (latest.pendingManualResults ?? []);
      return {
        ...latest,
        // Completely failed sync MUST NOT advance checkpointAt or lastSuccessfulAt.
        // On final attempt, advance lastCycleCompletedAt so the next cycle is scheduled from now.
        ...(isFinal
          ? {
              lastCycleCompletedAt: failedAt,
              lastCycleOutcome: 'failed' as const,
              nextScheduledAt: isAuthError
                ? null
                : new Date(failedAtMs + syncIntervalMsForFailure).toISOString(),
              currentCycleId: null,
            }
          : {}),
        currentAttempt: options?.attempt ?? latest.currentAttempt ?? 1,
        lastAttemptAt: startedAtIso,
        activeSyncId: null,
        status: isAuthError ? 'reconnect_required' : 'failed',
        lastErrorCategory: errorCategory,
        lastResult: pickLatestSyncResult(latest.lastResult, failedSummary),
        pendingManualResults: nextPendingManual,
      };
    });
    throw cause;
  } finally {
    await releaseGmailSyncLock(db, ownerId);
  }
}

async function acquireGmailSyncLock(db: DbClient, owner: string): Promise<boolean> {
  const now = Date.now();
  let acquired = false;
  await db.withExclusiveTransaction(async (transactionDb) => {
    const lock = await transactionDb.get<{ value: string }>(
      'SELECT value FROM app_operational_state WHERE key = ?',
      [GMAIL_SYNC_LOCK_KEY],
    );
    if (lock) {
      try {
        const parsed = JSON.parse(lock.value) as { owner?: string };
        // Ownership-based lock: never expire while a legitimate cycle owns it.
        // Orphaned locks from killed processes are cleared explicitly after confirming
        // with native WorkManager that no worker is active.
        if (parsed.owner && parsed.owner !== owner) return;
      } catch {
        // Malformed lock entry is safe to replace under the exclusive transaction.
      }
    }
    await transactionDb.run(
      `INSERT INTO app_operational_state (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      [
        GMAIL_SYNC_LOCK_KEY,
        JSON.stringify({ owner, startedAt: new Date(now).toISOString() }),
        new Date(now).toISOString(),
      ],
    );
    acquired = true;
  });
  return acquired;
}

async function releaseGmailSyncLock(db: DbClient, owner: string): Promise<void> {
  try {
    await db.withExclusiveTransaction(async (transactionDb) => {
      const lock = await transactionDb.get<{ value: string }>(
        'SELECT value FROM app_operational_state WHERE key = ?',
        [GMAIL_SYNC_LOCK_KEY],
      );
      if (!lock) return;
      const parsed = JSON.parse(lock.value) as { owner?: string };
      if (parsed.owner === owner) {
        await transactionDb.run('DELETE FROM app_operational_state WHERE key = ?', [
          GMAIL_SYNC_LOCK_KEY,
        ]);
      }
    });
  } catch {
    // Ignore sync lock release failures.
  }
}

export function resolveSyncSearchWindow(
  state: GmailSyncState,
  mode: GmailSyncMode,
  now: number,
): { startTime: number; endTime: number; kind: GmailSyncWindowKind } {
  const cutoffMs = Math.max(0, now - GMAIL_MAX_LOOKBACK_MS);
  if (mode === 'manual') {
    return {
      startTime: cutoffMs,
      endTime: now,
      kind: 'rolling_7_days',
    };
  }
  const checkpoint = state.checkpointAt ?? state.lastSuccessfulAt;
  if (!checkpoint) {
    // First-time connection: perform an initial 7-day discovery instead of skipping history.
    return {
      startTime: cutoffMs,
      endTime: now,
      kind: 'initial_7_days',
    };
  }
  const checkpointTime = Date.parse(checkpoint);
  if (!Number.isFinite(checkpointTime) || checkpointTime > now) {
    // Safely fall back to the strict 7-day cutoff on corrupt or future checkpoints.
    return {
      startTime: cutoffMs,
      endTime: now,
      kind: 'initial_7_days',
    };
  }
  const startTime = Math.max(checkpointTime - GMAIL_CHECKPOINT_OVERLAP_MS, cutoffMs);
  return {
    startTime,
    endTime: now,
    kind: startTime <= cutoffMs ? 'rolling_7_days' : 'incremental',
  };
}

function parseMessageInternalDate(message: GmailMessage): number | undefined {
  const internalDate = Number(message.internalDate);
  return Number.isFinite(internalDate) ? internalDate : undefined;
}

function isRetryEntryExpired(entry: GmailMessageRetryEntry, cutoffMs: number): boolean {
  if (
    typeof entry.internalDateMs === 'number' &&
    Number.isFinite(entry.internalDateMs) &&
    entry.internalDateMs > 0
  ) {
    return entry.internalDateMs < cutoffMs;
  }
  const firstSeenMs = Date.parse(entry.firstSeenAt);
  if (Number.isFinite(firstSeenMs)) {
    return firstSeenMs < cutoffMs;
  }
  // Both internalDateMs and firstSeenAt are missing/malformed: delete deterministically
  // so retry attempts (lastAttemptAt) can never extend retention indefinitely.
  return true;
}

/**
 * Deletes every Gmail retry-state record across ALL connections and ALL statuses
 * (pending_retry, deferred, attention, expired) whose age is strictly older than 7 days.
 * Prefers internal_date_ms, falls back to first_seen_at, and deletes rows where
 * both timestamps are missing/malformed so last_attempt_at never extends retention.
 */
export async function pruneExpiredGmailRetryState(
  db: DbClient,
  nowMs: number = Date.now(),
): Promise<number> {
  const cutoffMs = nowMs - GMAIL_RETRY_RETENTION_MS;
  await db.run(
    `DELETE FROM gmail_message_retry_state
     WHERE COALESCE(
       CASE
         WHEN internal_date_ms IS NOT NULL AND internal_date_ms > 0 THEN internal_date_ms
         ELSE NULL
       END,
       CASE
         WHEN first_seen_at IS NOT NULL AND julianday(first_seen_at) IS NOT NULL
           THEN (julianday(first_seen_at) - 2440587.5) * 86400000.0
         ELSE NULL
       END
     ) < ?
     OR COALESCE(
       CASE
         WHEN internal_date_ms IS NOT NULL AND internal_date_ms > 0 THEN internal_date_ms
         ELSE NULL
       END,
       CASE
         WHEN first_seen_at IS NOT NULL AND julianday(first_seen_at) IS NOT NULL
           THEN (julianday(first_seen_at) - 2440587.5) * 86400000.0
         ELSE NULL
       END
     ) IS NULL`,
    [cutoffMs],
  );
  const row = await db.get<{ count: number }>('SELECT changes() AS count');
  return row?.count ?? 0;
}

function pickLaterIsoTimestamp(existing: string | null, candidate: string): string {
  if (!existing) return candidate;
  const existingMs = Date.parse(existing);
  const candidateMs = Date.parse(candidate);
  if (!Number.isFinite(existingMs)) return candidate;
  if (!Number.isFinite(candidateMs)) return existing;
  return existingMs > candidateMs ? existing : candidate;
}

function isDeferredEntryEligible(
  entry: GmailMessageRetryEntry,
  nowMs: number,
  syncIntervalMs: number,
): boolean {
  if (entry.nextEligibleAt) {
    const eligibleAtMs = Date.parse(entry.nextEligibleAt);
    if (Number.isFinite(eligibleAtMs)) {
      return nowMs >= eligibleAtMs;
    }
  }
  const lastAttemptMs = Date.parse(entry.lastAttemptAt);
  if (Number.isFinite(lastAttemptMs)) {
    return nowMs >= lastAttemptMs + syncIntervalMs;
  }
  return false;
}

function recordRetryableMessage(
  retryState: Map<string, GmailMessageRetryEntry>,
  messageId: string,
  reason: GmailMessageRetryReason,
  nowMs: number,
  nowIso: string,
  internalDateMs?: number,
  syncIntervalMs?: number,
): void {
  const existing = retryState.get(messageId);
  const attempts = (existing?.attempts ?? 0) + 1;
  const firstSeenAt = existing?.firstSeenAt ?? nowIso;
  const resolvedInternalDateMs =
    typeof internalDateMs === 'number' && Number.isFinite(internalDateMs)
      ? internalDateMs
      : existing?.internalDateMs;
  // Transient API failures that exhaust 3 attempts are deferred until the next scheduled batch
  // (persisted nextEligibleAt) so repeated invocations in the same batch never reset attempts.
  // Non-transient failures move to 'attention' after 3 attempts.
  const status: GmailMessageRetryEntry['status'] =
    attempts >= GMAIL_MESSAGE_MAX_RETRY_ATTEMPTS
      ? reason === 'transient_api'
        ? 'deferred'
        : 'attention'
      : 'pending_retry';
  const nextEligibleAt =
    status === 'deferred'
      ? existing?.status === 'deferred' &&
        existing.nextEligibleAt &&
        Number.isFinite(Date.parse(existing.nextEligibleAt))
        ? existing.nextEligibleAt
        : new Date(
            nowMs + (syncIntervalMs ?? DEFAULT_GMAIL_SYNC_INTERVAL_HOURS * 60 * 60_000),
          ).toISOString()
      : undefined;
  retryState.set(messageId, {
    messageId,
    reason,
    attempts,
    firstSeenAt,
    lastAttemptAt: nowIso,
    status,
    parserVersion: GMAIL_PARSER_VERSION,
    ...(resolvedInternalDateMs !== undefined ? { internalDateMs: resolvedInternalDateMs } : {}),
    ...(nextEligibleAt !== undefined ? { nextEligibleAt } : {}),
  });
}

type GmailMessageRetryRow = {
  connection_id: string;
  message_id: string;
  reason: GmailMessageRetryReason;
  status: GmailMessageRetryEntry['status'];
  attempts: number;
  first_seen_at: string;
  last_attempt_at: string;
  next_eligible_at: string | null;
  parser_version: number | null;
  internal_date_ms: number | null;
};

async function loadMessageRetryState(
  db: DbClient,
  connectionId: string,
): Promise<Map<string, GmailMessageRetryEntry>> {
  const rows = await db.all<GmailMessageRetryRow>(
    `SELECT connection_id, message_id, reason, status, attempts, first_seen_at,
            last_attempt_at, next_eligible_at, parser_version, internal_date_ms
     FROM gmail_message_retry_state
     WHERE connection_id = ?`,
    [connectionId],
  );
  const map = new Map<string, GmailMessageRetryEntry>();
  for (const row of rows) {
    map.set(row.message_id, {
      messageId: row.message_id,
      reason: row.reason,
      status: row.status,
      attempts: row.attempts,
      firstSeenAt: row.first_seen_at,
      lastAttemptAt: row.last_attempt_at,
      ...(row.next_eligible_at ? { nextEligibleAt: row.next_eligible_at } : {}),
      ...(row.parser_version !== null ? { parserVersion: row.parser_version } : {}),
      ...(row.internal_date_ms !== null ? { internalDateMs: row.internal_date_ms } : {}),
    });
  }
  return map;
}

async function saveMessageRetryState(
  db: DbClient,
  connectionId: string,
  retryState: Map<string, GmailMessageRetryEntry>,
): Promise<GmailMessageRetryEntry[]> {
  const entries = [...retryState.values()].sort(
    (a, b) => Date.parse(b.lastAttemptAt) - Date.parse(a.lastAttemptAt),
  );
  await db.withExclusiveTransaction(async (transactionDb) => {
    await transactionDb.run('DELETE FROM gmail_message_retry_state WHERE connection_id = ?', [
      connectionId,
    ]);
    for (const entry of entries) {
      await transactionDb.run(
        `INSERT INTO gmail_message_retry_state (
           connection_id, message_id, reason, status, attempts, first_seen_at,
           last_attempt_at, next_eligible_at, parser_version, internal_date_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          connectionId,
          entry.messageId,
          entry.reason,
          entry.status,
          entry.attempts,
          entry.firstSeenAt,
          entry.lastAttemptAt,
          entry.nextEligibleAt ?? null,
          entry.parserVersion ?? null,
          entry.internalDateMs ?? null,
        ],
      );
    }
  });
  return entries;
}

async function loadMetadataOrSkip(api: GmailApi, messageId: string): Promise<GmailMessage | null> {
  try {
    return await api.getMetadata(messageId);
  } catch (cause) {
    if (isDeletedGmailMessageError(cause)) return null;
    throw cause;
  }
}

async function loadFullMessageOrSkip(
  api: GmailApi,
  messageId: string,
): Promise<GmailMessage | null> {
  try {
    return await api.getFullMessage(messageId);
  } catch (cause) {
    if (isDeletedGmailMessageError(cause)) return null;
    throw cause;
  }
}

function isInScope(message: GmailMessage, startTime: number, endTime: number): boolean {
  const labels = message.labelIds ?? [];
  if (labels.includes('SPAM')) {
    return false;
  }
  const internalDate = Number(message.internalDate);
  return Number.isFinite(internalDate) && internalDate >= startTime && internalDate <= endTime;
}

function hasUnboundedOrOversizedText(message: GmailMessage): boolean {
  let totalSize = 0;
  let hasTextPart = false;
  let unsafeSize = false;

  const inspect = (part: GmailMessagePart | undefined): void => {
    if (!part || unsafeSize) return;
    const mimeType = part.mimeType?.toLowerCase();
    if (mimeType === 'text/plain' || mimeType === 'text/html') {
      hasTextPart = true;
      const declaredSize = part.body?.size;
      const estimatedSize =
        typeof declaredSize === 'number' && Number.isFinite(declaredSize) && declaredSize >= 0
          ? declaredSize
          : Math.floor(((part.body?.data?.length ?? 0) * 3) / 4);
      totalSize += estimatedSize;
      if (totalSize > GMAIL_BODY_MAX_BYTES) unsafeSize = true;
    }
    for (const child of part.parts ?? []) inspect(child);
  };
  inspect(message.payload);
  return !hasTextPart || unsafeSize;
}

function isPerMessageRetryableError(cause: unknown): boolean {
  return (
    cause instanceof GoogleApiError &&
    (cause.category === 'network' || cause.category === 'rate_limit' || cause.category === 'server')
  );
}

async function ensureGmailSyncStillOwned(connectionId: string, ownerId: string): Promise<void> {
  const state = await getGmailSyncState();
  if (state.connectionId !== connectionId || state.activeSyncId !== ownerId) {
    throw new Error('Gmail was disconnected during synchronization; no checkpoint was saved.');
  }
}

async function fingerprintEmailOccurrence(messageId: string, occurrence: number): Promise<string> {
  const digest = await digestStringAsync(
    CryptoDigestAlgorithm.SHA256,
    `${messageId}:${occurrence}`,
    { encoding: CryptoEncoding.HEX },
  );
  return `gmail:${digest}`;
}

function isDatabaseError(cause: unknown): boolean {
  if (!cause || typeof cause !== 'object') return false;
  const record = cause as { code?: unknown; name?: unknown; message?: unknown };
  const code = typeof record.code === 'string' ? record.code.toUpperCase() : '';
  const name = typeof record.name === 'string' ? record.name : '';
  const message = typeof record.message === 'string' ? record.message : '';
  return (
    code.startsWith('SQLITE') ||
    code.startsWith('DATABASE_') ||
    name === 'SqlCipherRollbackError' ||
    /unique\s+constraint|sqlite_|database\s+(?:operation|sql|is\s+locked)/i.test(message)
  );
}

function classifySyncError(cause: unknown): GmailSyncErrorCategory {
  if (cause instanceof GmailRetryStateCorruptError) return 'state';
  if (cause instanceof GoogleReauthorizationRequiredError) return 'authentication';
  if (cause instanceof GoogleApiError) {
    if (cause.category === 'authentication') return 'authentication';
    if (cause.category === 'permission') return 'permission';
    if (cause.category === 'network') return 'network';
    if (cause.category === 'rate_limit') return 'rate_limit';
    if (cause.category === 'server') return 'server';
  }
  if (isDatabaseError(cause)) return 'database';
  return 'api';
}
