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
import type { PendingTransactionSource } from '../../shared/types/domain';
import { matchGmailTransactionAccounts } from './gmailAccountMatcher';
import {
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
  getGmailSyncState,
  saveGmailSyncState,
  type GmailSyncErrorCategory,
  type GmailSyncState,
} from './gmailSyncState';
import { createId } from '../../shared/utils/ids';

export const GMAIL_INITIAL_LOOKBACK_MS = 6 * 60 * 60 * 1000;
export const GMAIL_MAX_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;
export const GMAIL_BACKGROUND_INTERVAL_MINUTES = 6 * 60;

const GMAIL_PENDING_SOURCE: PendingTransactionSource = 'email';
const GMAIL_BODY_MAX_BYTES = 192_000;
const GMAIL_SYNC_LOCK_KEY = 'gmail_sync_runtime_lock';
const GMAIL_SYNC_LOCK_TTL_MS = 60 * 60 * 1000;

export type GmailSyncResult = {
  checkedMessages: number;
  parsedTransactions: number;
  insertedTransactions: number;
  duplicateTransactions: number;
  completedAt: string;
};

let activeSync: { connectionId: string; promise: Promise<GmailSyncResult> } | null = null;

export class GmailSyncBusyError extends Error {
  constructor() {
    super('Gmail synchronization is already running.');
    this.name = 'GmailSyncBusyError';
  }
}

export function synchronizeGmailTransactions(
  db: DbClient,
  config: GoogleOAuthConfig,
): Promise<GmailSyncResult> {
  return getGmailSyncState().then((state) => {
    if (!state.account || !state.connectionId) {
      throw new Error('Connect Gmail before synchronizing transaction emails.');
    }

    if (activeSync?.connectionId === state.connectionId) return activeSync.promise;
    if (activeSync) {
      return activeSync.promise
        .catch(() => undefined)
        .then(() => synchronizeGmailTransactions(db, config));
    }

    const operation = performGmailSync(db, config, state.connectionId);
    activeSync = { connectionId: state.connectionId, promise: operation };
    void operation.then(
      () => {
        if (activeSync?.promise === operation) activeSync = null;
      },
      () => {
        if (activeSync?.promise === operation) activeSync = null;
      },
    );
    return operation;
  });
}

export function isGmailSyncDue(state: GmailSyncState, now = Date.now()): boolean {
  if (!state.account || state.status === 'reconnect_required') return false;
  if (state.status === 'syncing' || state.status === 'failed') return true;
  if (!state.lastSuccessfulAt) return true;
  const lastSuccessfulAt = Date.parse(state.lastSuccessfulAt);
  return (
    !Number.isFinite(lastSuccessfulAt) ||
    lastSuccessfulAt > now ||
    now - lastSuccessfulAt >= GMAIL_BACKGROUND_INTERVAL_MINUTES * 60_000
  );
}

async function performGmailSync(
  db: DbClient,
  config: GoogleOAuthConfig,
  connectionId: string,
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
    const startTime = getSyncStartTime(state, startedAt);
    await saveGmailSyncState({
      ...state,
      status: 'syncing',
      activeSyncId: ownerId,
      lastAttemptAt: startedAtIso,
      lastErrorCategory: null,
    });

    const result = {
      checkedMessages: 0,
      parsedTransactions: 0,
      insertedTransactions: 0,
      duplicateTransactions: 0,
    };
    const afterEpochSeconds = Math.max(0, Math.floor(startTime / 1000) - 1);
    let renewLockAfter = startedAt + GMAIL_SYNC_LOCK_TTL_MS / 2;
    let pageToken: string | undefined;
    const api = new GmailApi(
      new GoogleApiClient(new GoogleTokenManager(config, 'gmail'), 'gmail'),
    );
    const accounts = await listAccounts(db, false);
    do {
      const page = await api.listMessages(afterEpochSeconds, pageToken);
      for (const reference of page.messages ?? []) {
        if (!reference.id) continue;
        if (Date.now() >= renewLockAfter) {
          if (!(await renewGmailSyncLock(db, ownerId))) throw new GmailSyncBusyError();
          renewLockAfter = Date.now() + GMAIL_SYNC_LOCK_TTL_MS / 2;
        }
        const metadata = await loadMetadataOrSkip(api, reference.id);
        if (!metadata || !isInScope(metadata, startTime, startedAt)) continue;
        result.checkedMessages += 1;

        const sender = gmailHeader(metadata, 'From');
        const subject = gmailHeader(metadata, 'Subject');
        if (!isLikelyGmailTransactionEmail(sender, subject)) continue;
        if (hasAttachmentOrNonTextPart(metadata) || hasUnboundedOrOversizedText(metadata)) {
          continue;
        }

        const fullMessage = await loadFullMessageOrSkip(api, reference.id);
        if (!fullMessage || !isInScope(fullMessage, startTime, startedAt)) continue;
        if (hasAttachmentOrNonTextPart(fullMessage) || hasUnboundedOrOversizedText(fullMessage)) {
          continue;
        }

        const body = extractMessageText(fullMessage.payload);
        if (!body) continue;
        if (!isLikelyGmailTransactionEmail(sender, subject, body)) continue;
        const institutionCode = identifyGmailInstitution(sender);
        const searchableText = `${sender}\n${subject}\n${body}`;
        const transactions = parseGmailTransactions(
          searchableText,
          Number(metadata.internalDate),
          institutionCode,
        );

        for (const transaction of transactions) {
          await ensureGmailSyncStillOwned(connectionId, ownerId);
          result.parsedTransactions += 1;
          const accountMatch = matchGmailTransactionAccounts(accounts, transaction, searchableText);
          const fingerprint = await fingerprintEmailOccurrence(reference.id, transaction.occurrence);
          const insertion: CreatePendingTransactionResult = await createPendingTransaction(db, {
            id: `gmail-${fingerprint.slice(6, 30)}`,
            source: GMAIL_PENDING_SOURCE,
            fingerprint,
            type: transaction.type,
            amountPaise: transaction.amountPaise,
            localDate: transaction.localDate,
            localTime: transaction.localTime,
            merchant: transaction.merchant,
            paymentMethod: transaction.paymentMethod,
            categoryId: null,
            accountId: accountMatch.accountId,
            counterpartyAccountId: accountMatch.counterpartyAccountId,
            linkedTransactionId: null,
            referenceId: transaction.referenceId,
            maskedAccount: transaction.maskedAccount,
            institutionCode: transaction.institutionCode,
          });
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
    if (
      currentState.connectionId !== connectionId ||
      currentState.activeSyncId !== ownerId
    ) {
      throw new Error('Gmail was disconnected during synchronization; no checkpoint was saved.');
    }
    const completedAt = new Date().toISOString();
    await saveGmailSyncState({
      ...currentState,
      checkpointAt: startedAtIso,
      lastSuccessfulAt: completedAt,
      lastAttemptAt: startedAtIso,
      status: 'success',
      activeSyncId: null,
      lastErrorCategory: null,
    });
    return { ...result, completedAt };
  } catch (cause) {
    const errorCategory = classifySyncError(cause);
    const currentState = await getGmailSyncState();
    if (
      currentState.connectionId === connectionId &&
      currentState.activeSyncId === ownerId
    ) {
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
    await transactionDb.run(
      'UPDATE app_settings SET value = ? WHERE key = ?',
      [JSON.stringify({ owner, expiresAt: now + GMAIL_SYNC_LOCK_TTL_MS }), GMAIL_SYNC_LOCK_KEY],
    );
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
  const checkpoint = state.checkpointAt ?? state.lastSuccessfulAt;
  if (!checkpoint) return now - GMAIL_INITIAL_LOOKBACK_MS;
  const checkpointTime = Date.parse(checkpoint);
  const elapsed = now - checkpointTime;
  if (!Number.isFinite(checkpointTime) || elapsed < 0) {
    throw new Error('Gmail synchronization checkpoint is invalid; reconnect Gmail to retry safely.');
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

async function loadFullMessageOrSkip(api: GmailApi, messageId: string): Promise<GmailMessage | null> {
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
  return (
    Number.isFinite(internalDate) &&
    internalDate >= startTime &&
    internalDate <= endTime
  );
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

async function ensureGmailSyncStillOwned(
  connectionId: string,
  ownerId: string,
): Promise<void> {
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

