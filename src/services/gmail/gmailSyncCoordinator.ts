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
import {
  listCustomSmsRules,
  type CustomSmsRule,
} from '../../core/database/repositories/smsRules';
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
import {
  identifyGmailInstitution,
  isLikelyGmailTransactionEmail,
  parseGmailTransactions,
} from './gmailTransactionParser';
import {
  getEmailDetectionEnabled,
  getGmailSyncState,
  saveGmailSyncState,
  type GmailSyncErrorCategory,
  type GmailSyncState,
} from './gmailSyncState';
import { notifyGmailSyncFailure } from './gmailSyncNotifications';
import { createId } from '../../shared/utils/ids';

export const GMAIL_INITIAL_LOOKBACK_MS = 6 * 60 * 60 * 1000;
export const GMAIL_MAX_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;
export const GMAIL_BACKGROUND_INTERVAL_MINUTES = 6 * 60;

const GMAIL_PENDING_SOURCE: PendingTransactionSource = 'email';
const GMAIL_BODY_MAX_BYTES = 512_000;
const GMAIL_SYNC_LOCK_KEY = 'gmail_sync_runtime_lock';
const GMAIL_SYNC_LOCK_TTL_MS = 60 * 60 * 1000;

export type GmailSyncMode = 'manual' | 'automatic';

export type GmailSyncResult = {
  discoveredMessages: number;
  checkedMessages: number;
  nonBankSendersSkipped: number;
  inlineImagesIgnored: number;
  attachmentsSkipped: number;
  filterRejectedMessages: number;
  parserSkippedMessages: number;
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
  const operation = performGmailSync(db, config, connectionId, mode);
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
  if (state.status === 'syncing' || state.status === 'failed') return true;
  if (!state.lastSuccessfulAt) return true;
  const lastSuccessfulAt = Date.parse(state.lastSuccessfulAt);
  return (
    !Number.isFinite(lastSuccessfulAt) ||
    lastSuccessfulAt > now ||
    now - lastSuccessfulAt >= GMAIL_BACKGROUND_INTERVAL_MINUTES * 60_000
  );
}

function matchSharedCustomRule(
  rules: readonly CustomSmsRule[],
  transactionType: string,
  merchant: string | null,
  searchableText: string,
): string | null {
  if (transactionType !== 'expense' && transactionType !== 'income') return null;
  const normalizedMerchant = (merchant ?? '').trim().toLowerCase();
  const normalizedText = searchableText.toLowerCase();
  for (const rule of rules) {
    if (!rule.isEnabled) continue;
    if (rule.transactionType !== 'any' && rule.transactionType !== transactionType) continue;
    const keyword = rule.keyword.trim().toLowerCase();
    if (!keyword) continue;
    const target = rule.matchType === 'contains' ? normalizedText : normalizedMerchant || normalizedText;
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
        parsedTransactions: 0,
        insertedTransactions: 0,
        duplicateTransactions: 0,
        completedAt: new Date().toISOString(),
      };
    }
    const startTime = getSyncStartTime(state, startedAt, mode);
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
      parsedTransactions: 0,
      insertedTransactions: 0,
      duplicateTransactions: 0,
    };
    let decodedMessages = 0;
    let outOfScopeMessages = 0;
    let dbInsertFailures = 0;
    const afterEpochSeconds = Math.max(0, Math.floor(startTime / 1000) - 1);
    console.info(
      `[gmail-sync] start mode=${mode} windowHours=${((startedAt - startTime) / 3_600_000).toFixed(1)}`,
    );
    let renewLockAfter = startedAt + GMAIL_SYNC_LOCK_TTL_MS / 2;
    let pageToken: string | undefined;
    const api = new GmailApi(new GoogleApiClient(new GoogleTokenManager(config, 'gmail'), 'gmail'));
    const accounts = await listAccounts(db, false);
    const rulesEnabledRow = await db.get<{ value: string }>(
      'SELECT value FROM app_settings WHERE key = ?',
      ['custom_sms_rules_enabled'],
    );
    const customRules =
      rulesEnabledRow?.value === '1' ? await listCustomSmsRules(db) : [];
    do {
      const page = await api.listMessages(afterEpochSeconds, pageToken);
      for (const reference of page.messages ?? []) {
        if (!reference.id) continue;
        result.discoveredMessages += 1;
        if (Date.now() >= renewLockAfter) {
          if (!(await renewGmailSyncLock(db, ownerId))) throw new GmailSyncBusyError();
          renewLockAfter = Date.now() + GMAIL_SYNC_LOCK_TTL_MS / 2;
        }
        const metadata = await loadMetadataOrSkip(api, reference.id);
        if (!metadata || !isInScope(metadata, startTime, startedAt)) {
          outOfScopeMessages += 1;
          continue;
        }
        result.checkedMessages += 1;

        const sender = gmailHeader(metadata, 'From');
        const subject = gmailHeader(metadata, 'Subject');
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

        const fullMessage = await loadFullMessageOrSkip(api, reference.id);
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

        const body = extractMessageText(fullMessage.payload);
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
            console.warn(
              `[gmail-sync] db_insert_failed mode=${mode} error=${insertCause instanceof Error ? insertCause.name : 'unknown'}`,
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
    const completedAt = new Date().toISOString();
    await saveGmailSyncState({
      ...currentState,
      // Manual sync always scans only the latest 6 hours and must never advance
      // or overwrite the automatic recovery checkpoint.
      checkpointAt: mode === 'automatic' ? startedAtIso : currentState.checkpointAt,
      lastSuccessfulAt: mode === 'automatic' ? completedAt : currentState.lastSuccessfulAt,
      lastAttemptAt: startedAtIso,
      status: 'success',
      activeSyncId: null,
      lastErrorCategory: null,
    });
    console.info(
      `[gmail-sync] complete mode=${mode} discovered=${result.discoveredMessages} checked=${result.checkedMessages} outOfScope=${outOfScopeMessages} nonBank=${result.nonBankSendersSkipped} attachments=${result.attachmentsSkipped} filtered=${result.filterRejectedMessages} decoded=${decodedMessages} unparsed=${result.parserSkippedMessages} parsed=${result.parsedTransactions} dup=${result.duplicateTransactions} inserted=${result.insertedTransactions} dbErrors=${dbInsertFailures} checkpoint=${mode === 'automatic' ? 'updated' : 'preserved'}`,
    );
    return { ...result, completedAt };
  } catch (cause) {
    const errorCategory = classifySyncError(cause);
    console.warn(`[gmail-sync] failed mode=${mode} category=${errorCategory}`);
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
    if (mode === 'automatic') {
      await notifyGmailSyncFailure(db, `${connectionId}:${startedAtIso}:${errorCategory}`);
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
): number {
  if (mode === 'manual') {
    return now - GMAIL_INITIAL_LOOKBACK_MS;
  }
  const checkpoint = state.checkpointAt ?? state.lastSuccessfulAt;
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
      const size = part.body?.size;
      if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) {
        unsafeSize = true;
      } else {
        totalSize += size;
        if (totalSize > GMAIL_BODY_MAX_BYTES) unsafeSize = true;
      }
    }
    for (const child of part.parts ?? []) inspect(child);
  };
  inspect(message.payload);
  return !hasTextPart || unsafeSize;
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

function extractMessageText(payload: GmailMessagePart | undefined): string {
  const parts: { plain: string[]; html: string[] } = { plain: [], html: [] };
  collectTextParts(payload, parts);
  const plainText = parts.plain.join('\n').trim();
  return plainText || parts.html.map(stripHtml).join('\n').trim();
}

function collectTextParts(
  part: GmailMessagePart | undefined,
  output: { plain: string[]; html: string[] },
): void {
  if (!part || part.filename?.trim() || (part.body?.size ?? 0) > GMAIL_BODY_MAX_BYTES) return;
  const mimeType = part.mimeType?.toLowerCase();
  if (mimeType === 'text/plain' || mimeType === 'text/html') {
    const content = part.body?.data ? decodeBase64Url(part.body.data) : '';
    if (content) (mimeType === 'text/plain' ? output.plain : output.html).push(content);
  }
  for (const child of part.parts ?? []) collectTextParts(child, output);
}

function decodeBase64Url(value: string): string {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/g, '');
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const bytes: number[] = [];
  let buffer = 0;
  let bitCount = 0;
  for (const character of normalized) {
    const digit = alphabet.indexOf(character);
    if (digit < 0) continue;
    buffer = (buffer << 6) | digit;
    bitCount += 6;
    if (bitCount >= 8) {
      bitCount -= 8;
      bytes.push((buffer >> bitCount) & 0xff);
    }
  }
  const escaped = bytes.map((byte) => `%${byte.toString(16).padStart(2, '0')}`).join('');
  try {
    return decodeURIComponent(escaped);
  } catch {
    return bytes.map((byte) => String.fromCharCode(byte)).join('');
  }
}

function stripHtml(value: string): string {
  return decodeHtmlEntities(
    value
      .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, ' ')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, ' ')
      .replace(/<(?:br|\/p|\/div|\/tr|\/li)\b[^>]*>/gi, '\n')
      .replace(/<[^>]*>/g, ' ')
      .replace(/[ \t]+/g, ' '),
  );
}

function decodeHtmlEntities(value: string): string {
  const named: Record<string, string> = {
    amp: '&',
    apos: "'",
    gt: '>',
    lt: '<',
    nbsp: ' ',
    quot: '"',
  };
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, code: string) => {
    if (code[0] !== '#') return named[code.toLowerCase()] ?? entity;
    const isHex = code[1]?.toLowerCase() === 'x';
    const number = Number.parseInt(code.slice(isHex ? 2 : 1), isHex ? 16 : 10);
    return Number.isFinite(number) && number > 0 && number <= 0x10ffff
      ? String.fromCodePoint(number)
      : entity;
  });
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
  return 'api';
}
