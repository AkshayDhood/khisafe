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
  saveGmailSyncState,
  updateGmailSyncState,
  upsertPendingManualResult,
  type GmailSyncErrorCategory,
  type GmailSyncState,
  type GmailSyncSummary,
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
export const GMAIL_INITIAL_LOOKBACK_MS = GMAIL_MAX_LOOKBACK_MS;
export const GMAIL_CHECKPOINT_OVERLAP_MS = 5 * 60 * 1000;
export const GMAIL_BACKGROUND_INTERVAL_MINUTES = DEFAULT_GMAIL_SYNC_INTERVAL_HOURS * 60;
export const GMAIL_MESSAGE_MAX_RETRY_ATTEMPTS = 3;

const GMAIL_PENDING_SOURCE: PendingTransactionSource = 'email';
const GMAIL_BODY_MAX_BYTES = 1_500_000;
const GMAIL_SYNC_LOCK_KEY = 'gmail_sync_runtime_lock';
const GMAIL_SYNC_LOCK_TTL_MS = 15 * 60 * 1000;
const GMAIL_MESSAGE_RETRY_STATE_PREFIX = 'gmail_msg_retry_state:';
export const GMAIL_NETWORK_RETRY_DELAYS_MINUTES = [1, 2, 3] as const;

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
  status: 'pending_retry' | 'deferred' | 'attention';
  parserVersion?: number;
  internalDateMs?: number;
  nextEligibleAt?: string;
};

export type GmailSyncResult = {
  discoveredMessages: number;
  checkedMessages: number;
  nonBankSendersSkipped: number;
  inlineImagesIgnored: number;
  attachmentsSkipped: number;
  filterRejectedMessages: number;
  parserSkippedMessages: number;
  failedMessages: number;
  retryPendingMessages: number;
  attentionMessages: number;
  permanentlyDeletedSkipped: number;
  partial: boolean;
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
  managedByWorkManager?: boolean;
};

function shouldDeliverNotificationNow(mode: GmailSyncMode, managedByWorkManager: boolean): boolean {
  if (mode === 'automatic') return true;
  // For manual WorkManager syncs, evaluate AppState at delivery time:
  // foreground uses the summary popup; background/recents gets a notification.
  return managedByWorkManager && AppState.currentState !== 'active';
}

async function performGmailSyncWithRetries(
  db: DbClient,
  config: GoogleOAuthConfig,
  connectionId: string,
  mode: GmailSyncMode,
  options?: GmailSyncExecutionOptions,
): Promise<GmailSyncResult> {
  const managedByWorkManager = Boolean(options?.managedByWorkManager);
  const maxRetries = managedByWorkManager ? 0 : GMAIL_NETWORK_RETRY_DELAYS_MINUTES.length;
  let startedNotificationShown = false;

  if (
    shouldDeliverNotificationNow(mode, managedByWorkManager) &&
    (await getEmailDetectionEnabled())
  ) {
    await notifyGmailSyncStarted(db);
    startedNotificationShown = true;
  }

  for (let retryAttempt = 0; ; retryAttempt += 1) {
    const isFinalAttempt = retryAttempt >= maxRetries;
    try {
      const result = await performGmailSync(db, config, connectionId, mode, {
        suppressFailureNotification: !isFinalAttempt && !managedByWorkManager,
        managedByWorkManager,
        workRequestId: options?.workRequestId,
      });
      if (!result.partial) {
        if (shouldDeliverNotificationNow(mode, managedByWorkManager)) {
          if (await getEmailDetectionEnabled()) {
            await notifyGmailSyncCompleted(
              db,
              `${connectionId}:${result.completedAt}:success`,
              result.insertedTransactions,
              {
                duplicateCount: result.duplicateTransactions,
                attentionCount: result.attentionMessages,
              },
            );
          } else if (startedNotificationShown) {
            await dismissGmailSyncNotification();
          }
        } else if (startedNotificationShown) {
          await dismissGmailSyncNotification();
        }
        return result;
      }

      const postAttemptState = await getGmailSyncState();
      if (postAttemptState.lastErrorCategory !== 'network') {
        if (shouldDeliverNotificationNow(mode, managedByWorkManager) && isFinalAttempt) {
          // Non-network partial sync already notified via performGmailSync if it wasn't suppressed.
          return result;
        }
        if (shouldDeliverNotificationNow(mode, managedByWorkManager)) {
          await notifyGmailSyncFailure(
            db,
            `${connectionId}:${postAttemptState.lastAttemptAt ?? result.completedAt}:partial:${postAttemptState.lastErrorCategory ?? 'api'}`,
            {
              partial: true,
              failedMessages: result.failedMessages + result.retryPendingMessages,
            },
          );
        } else if (startedNotificationShown) {
          await dismissGmailSyncNotification();
        }
        return result;
      }
      if (isFinalAttempt) {
        return result;
      }
      const delayMinutes = GMAIL_NETWORK_RETRY_DELAYS_MINUTES[retryAttempt];
      await waitBeforeRetry(delayMinutes * 60_000);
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
      if (!isRetryableNetworkError(cause)) {
        if (
          shouldDeliverNotificationNow(mode, managedByWorkManager) &&
          startedNotificationShown &&
          !isFinalAttempt
        ) {
          // performGmailSync already replaced the notification when final; if suppressed on
          // an earlier attempt, post the generic failure notification now.
          const errorCategory = classifySyncError(cause);
          await notifyGmailSyncFailure(
            db,
            `${connectionId}:${new Date().toISOString()}:${errorCategory}`,
          );
        } else if (
          !shouldDeliverNotificationNow(mode, managedByWorkManager) &&
          startedNotificationShown
        ) {
          await dismissGmailSyncNotification();
        }
        throw cause;
      }
      if (isFinalAttempt) {
        throw cause;
      }
      const delayMinutes = GMAIL_NETWORK_RETRY_DELAYS_MINUTES[retryAttempt];
      await waitBeforeRetry(delayMinutes * 60_000);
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
        'SELECT value FROM app_settings WHERE key = ?',
        [GMAIL_SYNC_LOCK_KEY],
      );
      if (!lock) return;
      await transactionDb.run('DELETE FROM app_settings WHERE key = ?', [GMAIL_SYNC_LOCK_KEY]);
      cleared = true;
    });
  } catch {
    console.warn('[gmail-sync] orphan_lock_cleanup_failed');
  }
  return cleared;
}

export async function reconcileGmailSyncState(db?: DbClient): Promise<GmailSyncState> {
  const state = await getGmailSyncState();
  if (!state.account) return state;

  let workStatus: GmailWorkStatus | null = null;
  try {
    workStatus = await getGmailSyncWorkStatus();
  } catch {
    workStatus = null;
  }

  // If WorkManager reports the unique job is actively RUNNING, reflect that truthfully.
  if (workStatus?.exists && workStatus.state === 'RUNNING') {
    const nextState: GmailSyncState = {
      ...state,
      status: 'running',
      workRequestId: workStatus.workRequestId ?? state.workRequestId ?? null,
      lastMode: workStatus.mode ?? state.lastMode ?? null,
    };
    if (
      state.status !== nextState.status ||
      state.workRequestId !== nextState.workRequestId ||
      state.lastMode !== nextState.lastMode
    ) {
      await saveGmailSyncState(nextState);
    }
    return nextState;
  }

  // If WorkManager reports the unique job is ENQUEUED or BLOCKED (e.g. waiting for network),
  // reflect queued state without starting a duplicate job.
  if (workStatus?.exists && (workStatus.state === 'ENQUEUED' || workStatus.state === 'BLOCKED')) {
    const nextState: GmailSyncState = {
      ...state,
      status: 'queued',
      workRequestId: workStatus.workRequestId ?? state.workRequestId ?? null,
      lastMode: workStatus.mode ?? state.lastMode ?? null,
      activeSyncId: null,
    };
    if (
      state.status !== nextState.status ||
      state.workRequestId !== nextState.workRequestId ||
      state.activeSyncId !== null
    ) {
      await saveGmailSyncState(nextState);
    }
    return nextState;
  }

  // Otherwise, WorkManager has no active job. If no in-process JS sync is active either,
  // clear any orphaned SQLite lock and recover any stale queued/running state left by process death.
  if (!activeSync) {
    if (db) {
      await clearOrphanedGmailSyncLock(db);
    }
    if (state.status === 'running' || state.status === 'queued') {
      const recoveredStatus = workStatus?.state === 'CANCELLED' ? 'cancelled' : 'failed';
      const nextState: GmailSyncState = {
        ...state,
        status: recoveredStatus,
        activeSyncId: null,
        lastErrorCategory:
          recoveredStatus === 'cancelled' ? null : (state.lastErrorCategory ?? 'api'),
      };
      await saveGmailSyncState(nextState);
      return nextState;
    }
  }

  return state;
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
  if (state.status === 'failed' || state.status === 'cancelled') {
    // Avoid repeatedly launching a new full sync every time the user opens the app
    // right after a failure/interruption; wait for the next interval or manual trigger.
    if (state.lastAttemptAt) {
      const lastAttemptAt = Date.parse(state.lastAttemptAt);
      if (
        Number.isFinite(lastAttemptAt) &&
        lastAttemptAt <= now &&
        now - lastAttemptAt < intervalMs
      ) {
        return false;
      }
    }
    return true;
  }
  if (!state.lastSuccessfulAt) return true;
  const lastSuccessfulAt = Date.parse(state.lastSuccessfulAt);
  return (
    !Number.isFinite(lastSuccessfulAt) ||
    lastSuccessfulAt > now ||
    now - lastSuccessfulAt >= intervalMs
  );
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
  },
): Promise<GmailSyncResult> {
  const ownerId = createId();
  if (!(await acquireGmailSyncLock(db, ownerId))) throw new GmailSyncBusyError();
  const startedAt = Date.now();
  const startedAtIso = new Date(startedAt).toISOString();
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
        parsedTransactions: 0,
        insertedTransactions: 0,
        duplicateTransactions: 0,
        completedAt: new Date().toISOString(),
      };
    }
    const cutoffMs = Math.max(0, startedAt - GMAIL_MAX_LOOKBACK_MS);
    const startTime = getSyncStartTime(state, startedAt);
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

    const result = {
      discoveredMessages: 0,
      checkedMessages: 0,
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
      parsedTransactions: 0,
      insertedTransactions: 0,
      duplicateTransactions: 0,
    };
    let firstTransientErrorCategory: GmailSyncErrorCategory | null = null;
    const afterEpochSeconds = Math.max(0, Math.floor(startTime / 1000));
    let renewLockAfter = startedAt + GMAIL_SYNC_LOCK_TTL_MS / 2;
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
    const retryState = await loadMessageRetryState(db, connectionId);
    const seenMessageIds = new Set<string>();

    const processMessageId = async (messageId: string): Promise<void> => {
      if (!messageId || seenMessageIds.has(messageId)) return;
      seenMessageIds.add(messageId);
      result.discoveredMessages += 1;
      if (Date.now() >= renewLockAfter) {
        if (!(await renewGmailSyncLock(db, ownerId))) throw new GmailSyncBusyError();
        renewLockAfter = Date.now() + GMAIL_SYNC_LOCK_TTL_MS / 2;
      }

      const existingRetryEntry = retryState.get(messageId);
      if (existingRetryEntry && isRetryEntryExpired(existingRetryEntry, cutoffMs)) {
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
        retryState.delete(messageId);
        return;
      }
      result.checkedMessages += 1;

      const sender = decodeMimeHeader(gmailHeader(metadata, 'From'));
      const subject = decodeMimeHeader(gmailHeader(metadata, 'Subject'));
      // Strictly validate actual sender email domain before fetching full message contents.
      const senderInstitution = identifyGmailInstitution(sender);
      if (!senderInstitution) {
        result.nonBankSendersSkipped += 1;
        retryState.delete(messageId);
        return;
      }
      if (!isLikelyGmailTransactionEmail(sender, subject)) {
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
        retryState.delete(messageId);
        return;
      }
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
          const errorRecord =
            insertCause && typeof insertCause === 'object'
              ? (insertCause as { code?: unknown; name?: unknown })
              : null;
          const errorCode = typeof errorRecord?.code === 'string' ? errorRecord.code : 'unknown';
          const errorName = typeof errorRecord?.name === 'string' ? errorRecord.name : 'unknown';
          console.warn(
            `[gmail-sync] db_insert_failed mode=${mode} code=${errorCode} name=${errorName}`,
          );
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

    // Purge expired retry entries strictly BEFORE any Gmail API request or parser-version re-queue.
    for (const [id, entry] of retryState.entries()) {
      if (isRetryEntryExpired(entry, cutoffMs)) {
        retryState.delete(id);
      }
    }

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
    for (const messageId of directRetryIds) {
      await processMessageId(messageId);
    }

    do {
      const page = await api.listMessages(afterEpochSeconds, pageToken);
      for (const reference of page.messages ?? []) {
        if (!reference.id) continue;
        await processMessageId(reference.id);
      }
      pageToken = page.nextPageToken;
    } while (pageToken);

    // Final expiry purge before persisting retry state and counting outstanding retries.
    for (const [id, entry] of retryState.entries()) {
      if (isRetryEntryExpired(entry, cutoffMs)) {
        retryState.delete(id);
      }
    }

    // Persist retry state durably BEFORE advancing checkpoint, and compute counts from persisted state.
    const persistedRetryEntries = await saveMessageRetryState(db, connectionId, retryState);
    for (const entry of persistedRetryEntries) {
      if (entry.status === 'pending_retry') result.retryPendingMessages += 1;
      else if (entry.status === 'attention') result.attentionMessages += 1;
    }

    const currentState = await getGmailSyncState();
    if (currentState.connectionId !== connectionId || currentState.activeSyncId !== ownerId) {
      throw new Error('Gmail was disconnected during synchronization; no checkpoint was saved.');
    }
    result.partial = result.failedMessages > 0 || result.retryPendingMessages > 0;
    const completedAt = new Date().toISOString();
    const shouldAdvanceCheckpoint = !result.partial;
    const nextCheckpointAt = shouldAdvanceCheckpoint
      ? pickLaterIsoTimestamp(currentState.checkpointAt, startedAtIso)
      : currentState.checkpointAt;
    const nextLastSuccessfulAt = shouldAdvanceCheckpoint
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
      discoveredMessages: result.discoveredMessages,
      checkedMessages: result.checkedMessages,
      nonBankSendersSkipped: result.nonBankSendersSkipped,
      filterRejectedMessages: result.filterRejectedMessages,
      attachmentsSkipped: result.attachmentsSkipped,
      parserSkippedMessages: result.parserSkippedMessages,
      parsedTransactions: result.parsedTransactions,
      insertedTransactions: result.insertedTransactions,
      duplicateTransactions: result.duplicateTransactions,
      failedMessages: result.failedMessages,
      retryPendingMessages: result.retryPendingMessages,
      attentionMessages: result.attentionMessages,
      partial: result.partial,
      completedAt,
    };
    await updateGmailSyncState((latest) => {
      if (latest.connectionId !== connectionId || latest.activeSyncId !== ownerId) {
        return latest;
      }
      const nextPendingManual =
        mode === 'manual' && summary.workRequestId
          ? upsertPendingManualResult(latest.pendingManualResults, summary)
          : (latest.pendingManualResults ?? []);
      return {
        ...latest,
        // Both automatic and manual sync share the same checkpoint advancement rule.
        // Partial syncs keep the previous checkpoint so retryable failures are retried next cycle.
        // Once a message exceeds bounded retries it moves to 'attention' so future syncs can progress.
        checkpointAt: nextCheckpointAt,
        lastSuccessfulAt: nextLastSuccessfulAt,
        lastAttemptAt: startedAtIso,
        status: result.partial ? 'failed' : 'completed',
        activeSyncId: null,
        lastErrorCategory: result.partial ? partialErrorCategory : null,
        lastResult: pickLatestSyncResult(latest.lastResult, summary),
        pendingManualResults: nextPendingManual,
      };
    });
    if (
      result.partial &&
      !options?.suppressFailureNotification &&
      shouldDeliverNotificationNow(mode, Boolean(options?.managedByWorkManager))
    ) {
      await notifyGmailSyncFailure(
        db,
        `${connectionId}:${startedAtIso}:partial:${partialErrorCategory ?? 'retry'}`,
        {
          partial: true,
          failedMessages: result.failedMessages + result.retryPendingMessages,
          networkRetriesExhausted: partialErrorCategory === 'network',
        },
      );
    }
    return { ...result, completedAt };
  } catch (cause) {
    const errorCategory = classifySyncError(cause);
    const errorRecord =
      cause && typeof cause === 'object' ? (cause as { code?: unknown; name?: unknown }) : null;
    const errorCode = typeof errorRecord?.code === 'string' ? errorRecord.code : 'unknown';
    const errorName = typeof errorRecord?.name === 'string' ? errorRecord.name : 'unknown';
    console.warn(
      `[gmail-sync] failed mode=${mode} category=${errorCategory} code=${errorCode} name=${errorName}`,
    );
    await updateGmailSyncState((latest) => {
      if (latest.connectionId !== connectionId || latest.activeSyncId !== ownerId) {
        return latest;
      }
      const failedAt = new Date().toISOString();
      const failedSummary: GmailSyncSummary = {
        workRequestId: options?.workRequestId ?? latest.workRequestId ?? null,
        mode,
        status: 'failed',
        discoveredMessages: 0,
        checkedMessages: 0,
        nonBankSendersSkipped: 0,
        filterRejectedMessages: 0,
        attachmentsSkipped: 0,
        parserSkippedMessages: 0,
        parsedTransactions: 0,
        insertedTransactions: 0,
        duplicateTransactions: 0,
        failedMessages: 0,
        retryPendingMessages: 0,
        attentionMessages: 0,
        partial: false,
        completedAt: failedAt,
      };
      const nextPendingManual =
        mode === 'manual' && failedSummary.workRequestId
          ? upsertPendingManualResult(latest.pendingManualResults, failedSummary)
          : (latest.pendingManualResults ?? []);
      return {
        ...latest,
        lastAttemptAt: startedAtIso,
        activeSyncId: null,
        status:
          errorCategory === 'authentication' || errorCategory === 'permission'
            ? 'reconnect_required'
            : 'failed',
        lastErrorCategory: errorCategory,
        lastResult: pickLatestSyncResult(latest.lastResult, failedSummary),
        pendingManualResults: nextPendingManual,
      };
    });
    if (
      !options?.suppressFailureNotification &&
      shouldDeliverNotificationNow(mode, Boolean(options?.managedByWorkManager))
    ) {
      await notifyGmailSyncFailure(db, `${connectionId}:${startedAtIso}:${errorCategory}`, {
        networkRetriesExhausted: errorCategory === 'network',
      });
    }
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
      'SELECT value FROM app_settings WHERE key = ?',
      [GMAIL_SYNC_LOCK_KEY],
    );
    if (lock) {
      try {
        const parsed = JSON.parse(lock.value) as { expiresAt?: number };
        if (typeof parsed.expiresAt === 'number' && parsed.expiresAt > now) return;
      } catch {
        // A malformed or abandoned lease is safe to replace under the exclusive transaction.
      }
    }
    await transactionDb.run(
      `INSERT INTO app_settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      [GMAIL_SYNC_LOCK_KEY, JSON.stringify({ owner, expiresAt: now + GMAIL_SYNC_LOCK_TTL_MS })],
    );
    acquired = true;
  });
  return acquired;
}

async function renewGmailSyncLock(db: DbClient, owner: string): Promise<boolean> {
  const now = Date.now();
  let renewed = false;
  await db.withExclusiveTransaction(async (transactionDb) => {
    const lock = await transactionDb.get<{ value: string }>(
      'SELECT value FROM app_settings WHERE key = ?',
      [GMAIL_SYNC_LOCK_KEY],
    );
    if (!lock) return;
    try {
      const parsed = JSON.parse(lock.value) as { owner?: string };
      if (parsed.owner !== owner) return;
    } catch {
      return;
    }
    await transactionDb.run('UPDATE app_settings SET value = ? WHERE key = ?', [
      JSON.stringify({ owner, expiresAt: now + GMAIL_SYNC_LOCK_TTL_MS }),
      GMAIL_SYNC_LOCK_KEY,
    ]);
    renewed = true;
  });
  return renewed;
}

async function releaseGmailSyncLock(db: DbClient, owner: string): Promise<void> {
  try {
    await db.withExclusiveTransaction(async (transactionDb) => {
      const lock = await transactionDb.get<{ value: string }>(
        'SELECT value FROM app_settings WHERE key = ?',
        [GMAIL_SYNC_LOCK_KEY],
      );
      if (!lock) return;
      const parsed = JSON.parse(lock.value) as { owner?: string };
      if (parsed.owner === owner) {
        await transactionDb.run('DELETE FROM app_settings WHERE key = ?', [GMAIL_SYNC_LOCK_KEY]);
      }
    });
  } catch {
    console.warn('[gmail-sync] sync_lock_release_failed');
  }
}

function getSyncStartTime(state: GmailSyncState, now: number): number {
  const cutoffMs = Math.max(0, now - GMAIL_MAX_LOOKBACK_MS);
  const checkpoint = state.checkpointAt ?? state.lastSuccessfulAt;
  if (!checkpoint) return cutoffMs;
  const checkpointTime = Date.parse(checkpoint);
  if (!Number.isFinite(checkpointTime) || checkpointTime > now) {
    // Safely fall back to the strict 7-day cutoff on missing, corrupt, or future checkpoints.
    return cutoffMs;
  }
  return Math.max(checkpointTime - GMAIL_CHECKPOINT_OVERLAP_MS, cutoffMs);
}

function parseMessageInternalDate(message: GmailMessage): number | undefined {
  const internalDate = Number(message.internalDate);
  return Number.isFinite(internalDate) ? internalDate : undefined;
}

function isRetryEntryExpired(entry: GmailMessageRetryEntry, cutoffMs: number): boolean {
  if (typeof entry.internalDateMs === 'number' && Number.isFinite(entry.internalDateMs)) {
    return entry.internalDateMs < cutoffMs;
  }
  const firstSeenMs = Date.parse(entry.firstSeenAt);
  if (Number.isFinite(firstSeenMs)) {
    return firstSeenMs < cutoffMs;
  }
  // Unknown/invalid date: do not assume expired yet; metadata fetch will validate internalDate strictly.
  return false;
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

async function loadMessageRetryState(
  db: DbClient,
  connectionId: string,
): Promise<Map<string, GmailMessageRetryEntry>> {
  const row = await db.get<{ value: string }>('SELECT value FROM app_settings WHERE key = ?', [
    `${GMAIL_MESSAGE_RETRY_STATE_PREFIX}${connectionId}`,
  ]);
  const map = new Map<string, GmailMessageRetryEntry>();
  if (!row?.value) return map;
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.value);
  } catch {
    console.warn('[gmail-sync] retry_state_corrupt');
    throw new GmailRetryStateCorruptError();
  }
  if (!Array.isArray(parsed)) {
    console.warn('[gmail-sync] retry_state_corrupt');
    throw new GmailRetryStateCorruptError();
  }
  for (const item of parsed) {
    if (
      item &&
      typeof item === 'object' &&
      typeof (item as GmailMessageRetryEntry).messageId === 'string' &&
      (item as GmailMessageRetryEntry).messageId.trim() &&
      typeof (item as GmailMessageRetryEntry).attempts === 'number' &&
      typeof (item as GmailMessageRetryEntry).firstSeenAt === 'string' &&
      typeof (item as GmailMessageRetryEntry).lastAttemptAt === 'string' &&
      ((item as GmailMessageRetryEntry).status === 'pending_retry' ||
        (item as GmailMessageRetryEntry).status === 'deferred' ||
        (item as GmailMessageRetryEntry).status === 'attention')
    ) {
      const entry = item as GmailMessageRetryEntry;
      map.set(entry.messageId, entry);
    } else {
      console.warn('[gmail-sync] retry_state_corrupt');
      throw new GmailRetryStateCorruptError();
    }
  }
  return map;
}

async function saveMessageRetryState(
  db: DbClient,
  connectionId: string,
  retryState: Map<string, GmailMessageRetryEntry>,
): Promise<GmailMessageRetryEntry[]> {
  const key = `${GMAIL_MESSAGE_RETRY_STATE_PREFIX}${connectionId}`;
  if (retryState.size === 0) {
    await db.run('DELETE FROM app_settings WHERE key = ?', [key]);
    return [];
  }
  // Retain all in-window unresolved entries without silent eviction.
  const entries = [...retryState.values()].sort(
    (a, b) => Date.parse(b.lastAttemptAt) - Date.parse(a.lastAttemptAt),
  );
  await db.run(
    `INSERT INTO app_settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [key, JSON.stringify(entries)],
  );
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
  if (labels.includes('SPAM') || (!labels.includes('INBOX') && !labels.includes('TRASH'))) {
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
