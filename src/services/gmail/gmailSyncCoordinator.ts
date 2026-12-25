import { CryptoDigestAlgorithm, CryptoEncoding, digestStringAsync } from 'expo-crypto';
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
  identifyGmailInstitution,
  isLikelyGmailTransactionEmail,
  parseGmailTransactions,
  type ParsedGmailTransaction,
} from './gmailTransactionParser';
import {
  DEFAULT_GMAIL_SYNC_INTERVAL_HOURS,
  getEmailDetectionEnabled,
  getGmailSyncIntervalHours,
  getGmailSyncState,
  normalizeGmailSyncIntervalHours,
  saveGmailSyncState,
  type GmailSyncErrorCategory,
  type GmailSyncState,
} from './gmailSyncState';
import {
  dismissGmailSyncNotification,
  notifyGmailSyncCompleted,
  notifyGmailSyncFailure,
  notifyGmailSyncStarted,
} from './gmailSyncNotifications';
import { createId } from '../../shared/utils/ids';

export const GMAIL_INITIAL_LOOKBACK_MS = 6 * 60 * 60 * 1000;
export const GMAIL_MAX_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;
export const GMAIL_BACKGROUND_INTERVAL_MINUTES = DEFAULT_GMAIL_SYNC_INTERVAL_HOURS * 60;

const GMAIL_PENDING_SOURCE: PendingTransactionSource = 'email';
const GMAIL_BODY_MAX_BYTES = 1_500_000;
const GMAIL_SYNC_LOCK_KEY = 'gmail_sync_runtime_lock';
const GMAIL_SYNC_LOCK_TTL_MS = 60 * 60 * 1000;
const GMAIL_NETWORK_RETRY_DELAYS_MINUTES = [1, 2, 3] as const;

export type GmailSyncMode = 'manual' | 'automatic';

export type GmailSyncResult = {
  discoveredMessages: number;
  checkedMessages: number;
  nonBankSendersSkipped: number;
  inlineImagesIgnored: number;
  attachmentsSkipped: number;
  filterRejectedMessages: number;
  parserSkippedMessages: number;
  failedMessages: number;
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
): Promise<GmailSyncResult> {
  const operation = performGmailSyncWithRetries(db, config, connectionId, mode);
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

async function performGmailSyncWithRetries(
  db: DbClient,
  config: GoogleOAuthConfig,
  connectionId: string,
  mode: GmailSyncMode,
): Promise<GmailSyncResult> {
  const maxRetries = GMAIL_NETWORK_RETRY_DELAYS_MINUTES.length;
  const isAutomatic = mode === 'automatic';
  let startedNotificationShown = false;

  if (isAutomatic && (await getEmailDetectionEnabled())) {
    await notifyGmailSyncStarted(db);
    startedNotificationShown = true;
  }

  for (let retryAttempt = 0; ; retryAttempt += 1) {
    const isFinalAttempt = retryAttempt >= maxRetries;
    try {
      const result = await performGmailSync(db, config, connectionId, mode, {
        suppressFailureNotification: !isFinalAttempt,
      });
      if (!result.partial || result.failedMessages <= 0) {
        if (isAutomatic) {
          if (await getEmailDetectionEnabled()) {
            await notifyGmailSyncCompleted(
              db,
              `${connectionId}:${result.completedAt}:success`,
              result.insertedTransactions,
            );
          } else if (startedNotificationShown) {
            await dismissGmailSyncNotification();
          }
        }
        return result;
      }

      const postAttemptState = await getGmailSyncState();
      if (postAttemptState.lastErrorCategory !== 'network') {
        if (isAutomatic && isFinalAttempt) {
          // Non-network partial sync already notified via performGmailSync if it wasn't suppressed.
          return result;
        }
        if (isAutomatic) {
          await notifyGmailSyncFailure(
            db,
            `${connectionId}:${postAttemptState.lastAttemptAt ?? result.completedAt}:partial:${postAttemptState.lastErrorCategory ?? 'api'}`,
            { partial: true, failedMessages: result.failedMessages },
          );
        }
        return result;
      }
      if (isFinalAttempt) {
        const nextCycleHours = await getGmailSyncIntervalHours();
        console.info(`[gmail-sync] retries_exhausted nextCycleHours=${nextCycleHours}`);
        return result;
      }
      const delayMinutes = GMAIL_NETWORK_RETRY_DELAYS_MINUTES[retryAttempt];
      console.info(
        `[gmail-sync] network_retry attempt=${retryAttempt + 1} maxRetries=${maxRetries} delayMinutes=${delayMinutes}`,
      );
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
        if (isAutomatic && startedNotificationShown) {
          // performGmailSync already replaced the notification when final; if suppressed on
          // an earlier attempt, post the generic failure notification now.
          if (!isFinalAttempt) {
            const errorCategory = classifySyncError(cause);
            await notifyGmailSyncFailure(
              db,
              `${connectionId}:${new Date().toISOString()}:${errorCategory}`,
            );
          }
        }
        throw cause;
      }
      if (isFinalAttempt) {
        const nextCycleHours = await getGmailSyncIntervalHours();
        console.info(`[gmail-sync] retries_exhausted nextCycleHours=${nextCycleHours}`);
        throw cause;
      }
      const delayMinutes = GMAIL_NETWORK_RETRY_DELAYS_MINUTES[retryAttempt];
      console.info(
        `[gmail-sync] network_retry attempt=${retryAttempt + 1} maxRetries=${maxRetries} delayMinutes=${delayMinutes}`,
      );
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

export function synchronizeGmailTransactions(
  db: DbClient,
  config: GoogleOAuthConfig,
  mode: GmailSyncMode = 'automatic',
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
      return startActiveSync(db, config, connectionId, mode);
    }

    const waitFor = queuedSync?.promise ?? activeSync.promise;
    const waitMode = queuedSync?.mode ?? activeSync.mode;
    console.info(`[gmail-sync] queued mode=${mode} after=${waitMode}`);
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
            return synchronizeGmailTransactions(db, config, mode);
          }
          const operation = startActiveSync(db, config, connectionId, mode);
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
  const intervalMs = normalizeGmailSyncIntervalHours(state.syncIntervalHours) * 60 * 60_000;
  if (state.status === 'syncing') return true;
  if (state.status === 'failed') {
    // After network retries are exhausted, wait for the next configured automatic cycle
    // instead of immediately restarting another retry loop on foreground resume.
    if (state.lastErrorCategory === 'network' && state.lastAttemptAt) {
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
  options?: { suppressFailureNotification?: boolean },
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
        partial: false,
        parsedTransactions: 0,
        insertedTransactions: 0,
        duplicateTransactions: 0,
        completedAt: new Date().toISOString(),
      };
    }
    const syncIntervalHours = await getGmailSyncIntervalHours();
    const startTime = getSyncStartTime(state, startedAt, mode, syncIntervalHours);
    await saveGmailSyncState({
      ...state,
      status: 'syncing',
      activeSyncId: ownerId,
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
      partial: false,
      parsedTransactions: 0,
      insertedTransactions: 0,
      duplicateTransactions: 0,
    };
    let decodedMessages = 0;
    let outOfScopeMessages = 0;
    let dbInsertFailures = 0;
    let firstTransientErrorCategory: GmailSyncErrorCategory | null = null;
    const afterEpochSeconds = Math.max(0, Math.floor(startTime / 1000) - 1);
    console.info(
      `[gmail-sync] start mode=${mode} windowHours=${((startedAt - startTime) / 3_600_000).toFixed(1)}`,
    );
    let renewLockAfter = startedAt + GMAIL_SYNC_LOCK_TTL_MS / 2;
    let pageToken: string | undefined;
    const api = new GmailApi(new GoogleApiClient(new GoogleTokenManager(config, 'gmail'), 'gmail'));
    const accounts = await listAccounts(db, false);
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
    do {
      const page = await api.listMessages(afterEpochSeconds, pageToken);
      for (const reference of page.messages ?? []) {
        if (!reference.id) continue;
        result.discoveredMessages += 1;
        if (Date.now() >= renewLockAfter) {
          if (!(await renewGmailSyncLock(db, ownerId))) throw new GmailSyncBusyError();
          renewLockAfter = Date.now() + GMAIL_SYNC_LOCK_TTL_MS / 2;
        }
        let metadata: GmailMessage | null;
        try {
          metadata = await loadMetadataOrSkip(api, reference.id);
        } catch (cause) {
          if (isPerMessageRetryableError(cause)) {
            result.failedMessages += 1;
            firstTransientErrorCategory = firstTransientErrorCategory ?? classifySyncError(cause);
            console.warn(
              `[gmail-sync] message_metadata_failed category=${classifySyncError(cause)}`,
            );
            continue;
          }
          throw cause;
        }
        if (!metadata || !isInScope(metadata, startTime, startedAt)) {
          outOfScopeMessages += 1;
          continue;
        }
        result.checkedMessages += 1;

        const sender = decodeMimeHeader(gmailHeader(metadata, 'From'));
        const subject = decodeMimeHeader(gmailHeader(metadata, 'Subject'));
        // Strictly validate actual sender email domain before fetching full message contents.
        const senderInstitution = identifyGmailInstitution(sender);
        if (!senderInstitution) {
          result.nonBankSendersSkipped += 1;
          continue;
        }
        if (!isLikelyGmailTransactionEmail(sender, subject)) {
          result.filterRejectedMessages += 1;
          continue;
        }

        let fullMessage: GmailMessage | null;
        try {
          fullMessage = await loadFullMessageOrSkip(api, reference.id);
        } catch (cause) {
          if (isPerMessageRetryableError(cause)) {
            result.failedMessages += 1;
            firstTransientErrorCategory = firstTransientErrorCategory ?? classifySyncError(cause);
            console.warn(`[gmail-sync] message_fetch_failed category=${classifySyncError(cause)}`);
            continue;
          }
          throw cause;
        }
        if (!fullMessage || !isInScope(fullMessage, startTime, startedAt)) {
          outOfScopeMessages += 1;
          continue;
        }
        result.inlineImagesIgnored += countInlineImages(fullMessage);
        if (hasAttachmentOrNonTextPart(fullMessage)) {
          result.attachmentsSkipped += 1;
          continue;
        }
        if (hasUnboundedOrOversizedText(fullMessage)) {
          result.parserSkippedMessages += 1;
          continue;
        }

        const body = extractEmailMessageText(fullMessage.payload, GMAIL_BODY_MAX_BYTES);
        if (!body) {
          result.parserSkippedMessages += 1;
          continue;
        }
        decodedMessages += 1;
        if (!isLikelyGmailTransactionEmail(sender, subject, body)) {
          result.filterRejectedMessages += 1;
          continue;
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
          continue;
        }

        for (const transaction of transactions) {
          await ensureGmailSyncStillOwned(connectionId, ownerId);
          result.parsedTransactions += 1;
          const accountMatch = matchGmailTransactionAccounts(accounts, transaction, searchableText);
          const fingerprint = await fingerprintEmailOccurrence(
            reference.id,
            transaction.occurrence,
          );
          if (
            !transaction.referenceId &&
            (await hasMatchingFallbackTransaction(db, transaction, accountMatch.accountId))
          ) {
            result.duplicateTransactions += 1;
            continue;
          }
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
            });
          } catch (insertCause) {
            dbInsertFailures += 1;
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
      }
      pageToken = page.nextPageToken;
    } while (pageToken);

    const currentState = await getGmailSyncState();
    if (currentState.connectionId !== connectionId || currentState.activeSyncId !== ownerId) {
      throw new Error('Gmail was disconnected during synchronization; no checkpoint was saved.');
    }
    result.partial = result.failedMessages > 0;
    const completedAt = new Date().toISOString();
    const shouldAdvanceCheckpoint = mode === 'automatic' && !result.partial;
    const partialErrorCategory = firstTransientErrorCategory ?? 'api';
    await saveGmailSyncState({
      ...currentState,
      // Manual sync scans at most the configured interval (reusing a more recent
      // valid checkpoint to avoid redundant overlap) and must never advance or
      // overwrite the automatic recovery checkpoint. Partial syncs also keep
      // the previous checkpoint so transient message failures are retried next cycle.
      checkpointAt: shouldAdvanceCheckpoint ? startedAtIso : currentState.checkpointAt,
      lastSuccessfulAt: shouldAdvanceCheckpoint ? completedAt : currentState.lastSuccessfulAt,
      lastAttemptAt: startedAtIso,
      status: result.partial ? 'failed' : 'success',
      activeSyncId: null,
      lastErrorCategory: result.partial ? partialErrorCategory : null,
    });
    if (mode === 'automatic' && result.partial && !options?.suppressFailureNotification) {
      await notifyGmailSyncFailure(
        db,
        `${connectionId}:${startedAtIso}:partial:${partialErrorCategory}`,
        {
          partial: true,
          failedMessages: result.failedMessages,
          networkRetriesExhausted: partialErrorCategory === 'network',
        },
      );
    }
    console.info(
      `[gmail-sync] complete mode=${mode} partial=${result.partial} discovered=${result.discoveredMessages} checked=${result.checkedMessages} outOfScope=${outOfScopeMessages} nonBank=${result.nonBankSendersSkipped} attachments=${result.attachmentsSkipped} filtered=${result.filterRejectedMessages} decoded=${decodedMessages} unparsed=${result.parserSkippedMessages} failedMsgs=${result.failedMessages} parsed=${result.parsedTransactions} dup=${result.duplicateTransactions} inserted=${result.insertedTransactions} dbErrors=${dbInsertFailures} checkpoint=${shouldAdvanceCheckpoint ? 'updated' : 'preserved'}`,
    );
    return { ...result, completedAt };
  } catch (cause) {
    const errorCategory = classifySyncError(cause);
    const errorRecord =
      cause && typeof cause === 'object'
        ? (cause as { code?: unknown; name?: unknown; message?: unknown; stack?: unknown })
        : null;
    const errorCode = typeof errorRecord?.code === 'string' ? errorRecord.code : undefined;
    const errorName = typeof errorRecord?.name === 'string' ? errorRecord.name : undefined;
    const errorMessage =
      cause instanceof Error
        ? cause.message
        : typeof errorRecord?.message === 'string'
          ? errorRecord.message
          : String(cause);
    console.warn(`[gmail-sync] failed mode=${mode} category=${errorCategory}`, {
      name: errorName,
      code: errorCode,
      message: errorMessage,
      stack: typeof errorRecord?.stack === 'string' ? errorRecord.stack : undefined,
    });
    const currentState = await getGmailSyncState();
    if (currentState.connectionId === connectionId && currentState.activeSyncId === ownerId) {
      await saveGmailSyncState({
        ...currentState,
        lastAttemptAt: startedAtIso,
        activeSyncId: null,
        status:
          errorCategory === 'authentication' || errorCategory === 'permission'
            ? 'reconnect_required'
            : 'failed',
        lastErrorCategory: errorCategory,
      });
    }
    if (mode === 'automatic' && !options?.suppressFailureNotification) {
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

function getSyncStartTime(
  state: GmailSyncState,
  now: number,
  mode: GmailSyncMode = 'automatic',
  syncIntervalHours: number = DEFAULT_GMAIL_SYNC_INTERVAL_HOURS,
): number {
  const checkpoint = state.checkpointAt ?? state.lastSuccessfulAt;
  if (mode === 'manual') {
    const intervalLookbackMs = Math.min(
      normalizeGmailSyncIntervalHours(syncIntervalHours) * 60 * 60 * 1000,
      GMAIL_MAX_LOOKBACK_MS,
    );
    if (checkpoint) {
      const checkpointTime = Date.parse(checkpoint);
      const elapsed = now - checkpointTime;
      if (Number.isFinite(checkpointTime) && elapsed >= 0 && elapsed < intervalLookbackMs) {
        return checkpointTime;
      }
    }
    return now - intervalLookbackMs;
  }
  if (!checkpoint) return now - GMAIL_INITIAL_LOOKBACK_MS;
  const checkpointTime = Date.parse(checkpoint);
  const elapsed = now - checkpointTime;
  if (!Number.isFinite(checkpointTime) || elapsed < 0) {
    throw new Error(
      'Gmail synchronization checkpoint is invalid; reconnect Gmail to retry safely.',
    );
  }
  return now - Math.min(elapsed, GMAIL_MAX_LOOKBACK_MS);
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

/**
 * Deterministic cross-source fallback deduplication for transactions without a UTR/reference
 * number (e.g., HDFC Pixel Play Credit Card email alerts).
 *
 * Requires matching account identity, type, amount, date AND either matching exact time
 * (when both carry a time) or matching non-empty merchant, so two legitimate same-amount
 * transactions on the same day at different times or merchants are NOT merged.
 */
function normalizeComparisonTime(value: string | null | undefined): string | null {
  if (!value?.trim()) return null;
  const match = /^([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(value.trim());
  if (!match) return null;
  return `${match[1].padStart(2, '0')}:${match[2]}:${match[3] ?? '00'}`;
}

async function hasMatchingFallbackTransaction(
  db: DbClient,
  transaction: ParsedGmailTransaction,
  matchedAccountId: string | null,
): Promise<boolean> {
  if (!matchedAccountId && !transaction.maskedAccount) return false;
  const normalizedMerchant = (transaction.merchant ?? '').trim().toLowerCase();
  const normalizedTime = normalizeComparisonTime(transaction.localTime);
  const hasTime = Boolean(normalizedTime);
  if (!hasTime && !normalizedMerchant) return false;

  const accountClauses: string[] = [];
  const pendingParams: (string | number)[] = [
    transaction.type,
    transaction.amountPaise,
    transaction.localDate,
  ];
  if (matchedAccountId) {
    accountClauses.push('account_id = ?');
    pendingParams.push(matchedAccountId);
  }
  if (transaction.maskedAccount) {
    accountClauses.push('masked_account = ?');
    pendingParams.push(transaction.maskedAccount);
  }
  if (accountClauses.length === 0) return false;

  // Build queries dynamically so no null values are passed to Android SQLCipher rawQuery.
  const rows = matchedAccountId
    ? await db.all<{ local_time: string | null; merchant: string | null }>(
        `SELECT local_time, merchant FROM pending_transactions
         WHERE status = 'pending'
           AND suggested_type = ?
           AND amount_paise = ?
           AND local_date = ?
           AND (${accountClauses.join(' OR ')})
         UNION ALL
         SELECT local_time, merchant FROM transactions
         WHERE type = ?
           AND amount_paise = ?
           AND local_date = ?
           AND account_id = ?`,
        [
          ...pendingParams,
          transaction.type,
          transaction.amountPaise,
          transaction.localDate,
          matchedAccountId,
        ],
      )
    : await db.all<{ local_time: string | null; merchant: string | null }>(
        `SELECT local_time, merchant FROM pending_transactions
         WHERE status = 'pending'
           AND suggested_type = ?
           AND amount_paise = ?
           AND local_date = ?
           AND (${accountClauses.join(' OR ')})`,
        pendingParams,
      );

  return rows.some((row) => {
    const existingMerchant = (row.merchant ?? '').trim().toLowerCase();
    const existingTime = normalizeComparisonTime(row.local_time);
    const sameTime = Boolean(hasTime && existingTime && existingTime === normalizedTime);
    const sameMerchant = Boolean(normalizedMerchant && existingMerchant === normalizedMerchant);
    return sameTime && (sameMerchant || !normalizedMerchant || !existingMerchant)
      ? true
      : sameMerchant && (!hasTime || !existingTime);
  });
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
