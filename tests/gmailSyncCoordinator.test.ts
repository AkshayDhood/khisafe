import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import type { DbClient } from '../src/core/database/connection/adapter';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import { listPendingTransactions } from '../src/core/database/repositories/smsReview';
import { GoogleApiClient, GoogleApiError } from '../src/core/google/googleApiClient';
import { buildGmailSupportedSendersQuery } from '../src/services/gmail/gmailApi';
import type { GoogleOAuthConfig } from '../src/core/google/googleOAuthConfig';
import {
  GMAIL_CHECKPOINT_OVERLAP_MS,
  GMAIL_CYCLE_RETRY_DELAYS_MS,
  GMAIL_MAX_CYCLE_ATTEMPTS,
  GMAIL_MAX_LOOKBACK_MS,
  GMAIL_MESSAGE_MAX_RETRY_ATTEMPTS,
  synchronizeGmailTransactions,
} from '../src/services/gmail/gmailSyncCoordinator';
import {
  GMAIL_PARSER_VERSION,
  isConfirmedNonTransactionGmailEmail,
  isLikelyGmailTransactionEmail,
} from '../src/services/gmail/gmailTransactionParser';
import {
  DEFAULT_GMAIL_SYNC_STATE,
  getGmailSyncState,
  saveGmailSyncState,
  setEmailDetectionPreference,
  setGmailSyncIntervalHours,
} from '../src/services/gmail/gmailSyncState';
import { clearMockSecureStore } from './mocks/expoSecureStore';

jest.mock('../src/services/referenceFingerprint', () => ({
  fingerprintReference: async (reference: string) => {
    const normalized = reference.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const hex = (input: string) => {
      let h = 2166136261;
      for (let i = 0; i < input.length; i += 1) {
        h ^= input.charCodeAt(i);
        h = Math.imul(h, 16777619);
      }
      const chunk = (h >>> 0).toString(16).padStart(8, '0');
      return chunk.repeat(8);
    };
    return { referenceHmac: hex(`hmac:${normalized}`), legacyReferenceHash: hex(normalized) };
  },
}));

const TEST_CONFIG: GoogleOAuthConfig = {
  appEnv: 'development',
  androidClientId: 'test-android-client-id.apps.googleusercontent.com',
  webClientId: null,
};

type FakeMessage = {
  id: string;
  internalDate: number;
  labelIds?: string[];
  from: string;
  subject: string;
  body: string;
  hasAttachment?: boolean;
  metadataStatus?: number;
  fullStatus?: number;
};

function toBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function buildBankTxBody(amount: string, merchant: string, ref: string): string {
  return `Your account was debited INR ${amount} at ${merchant} using UPI. Reference: ${ref}.`;
}

function createFakeGmailHarness(pages: FakeMessage[][], allMessages: Map<string, FakeMessage>) {
  const listedQueries: string[] = [];
  const requestedMessageIds: string[] = [];

  const spy = jest
    .spyOn(GoogleApiClient.prototype, 'requestJson')
    .mockImplementation(async (url: string) => {
      const parsed = new URL(url);
      if (parsed.pathname === '/gmail/v1/users/me/messages') {
        const q = parsed.searchParams.get('q') ?? '';
        listedQueries.push(q);
        const token = parsed.searchParams.get('pageToken');
        const pageIndex = token ? Number(token.replace('page-', '')) : 0;
        const pageMessages = pages[pageIndex] ?? [];
        const hasNext = pageIndex + 1 < pages.length;
        return {
          messages: pageMessages.map((m) => ({ id: m.id })),
          ...(hasNext ? { nextPageToken: `page-${pageIndex + 1}` } : {}),
        };
      }
      const id = decodeURIComponent(parsed.pathname.split('/').pop() ?? '');
      requestedMessageIds.push(id);
      const message = allMessages.get(id);
      const format = parsed.searchParams.get('format');
      if (!message) {
        throw new GoogleApiError('not_found', 'Not found', 404, false);
      }
      if (format === 'metadata') {
        if (message.metadataStatus === 404) {
          throw new GoogleApiError('not_found', 'Deleted', 404, false);
        }
        if (message.metadataStatus && message.metadataStatus >= 500) {
          throw new GoogleApiError('server', 'Server error', message.metadataStatus, true);
        }
        return {
          id: message.id,
          labelIds: message.labelIds ?? ['INBOX'],
          internalDate: String(message.internalDate),
          payload: {
            mimeType: 'multipart/alternative',
            headers: [
              { name: 'From', value: message.from },
              { name: 'Subject', value: message.subject },
            ],
          },
        };
      }
      if (message.fullStatus === 404) {
        throw new GoogleApiError('not_found', 'Deleted', 404, false);
      }
      if (message.fullStatus && message.fullStatus >= 500) {
        throw new GoogleApiError('server', 'Server error', message.fullStatus, true);
      }
      return {
        id: message.id,
        labelIds: message.labelIds ?? ['INBOX'],
        internalDate: String(message.internalDate),
        payload: {
          mimeType: 'multipart/mixed',
          parts: [
            {
              mimeType: 'text/plain',
              body: { data: toBase64Url(message.body) },
            },
            ...(message.hasAttachment
              ? [
                  {
                    mimeType: 'application/pdf',
                    filename: 'advice.pdf',
                    body: { attachmentId: 'att-1', size: 1200 },
                  },
                ]
              : []),
          ],
        },
      };
    });

  return { spy, listedQueries, requestedMessageIds };
}

describe('Gmail sync coordinator reliability', () => {
  let db: DbClient;
  const now = Date.parse('2026-12-29T07:00:00.000Z');
  const hourMs = 60 * 60 * 1000;
  const dayMs = 24 * hourMs;

  beforeEach(async () => {
    clearMockSecureStore();
    jest.restoreAllMocks();
    jest.spyOn(Date, 'now').mockReturnValue(now);
    db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    await setEmailDetectionPreference(true);
    await setGmailSyncIntervalHours(6);
    await saveGmailSyncState({
      ...DEFAULT_GMAIL_SYNC_STATE,
      account: { id: 'acct-1', email: 'user@example.com' },
      connectionId: 'conn-1',
      status: 'completed',
      checkpointAt: new Date(now - 3 * dayMs).toISOString(),
      lastSuccessfulAt: new Date(now - 3 * dayMs).toISOString(),
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('catches up after 2-3 days of inactivity during automatic sync (including Trash & grouped sender)', async () => {
    const messages: FakeMessage[] = [
      {
        id: 'msg-1',
        internalDate: now - 2.8 * dayMs,
        labelIds: ['TRASH'],
        from: 'HDFC Alerts <alerts@hdfcbank.net>',
        subject: 'Transaction alert',
        body: buildBankTxBody('100.00', 'Store One', 'REF0001'),
      },
      {
        id: 'msg-2',
        internalDate: now - 2 * dayMs,
        from: 'HDFC Alerts <alerts@hdfcbank.net>',
        subject: 'Transaction alert',
        body: buildBankTxBody('200.00', 'Store Two', 'REF0002'),
      },
      {
        id: 'msg-3',
        internalDate: now - 1 * dayMs,
        from: 'HDFC Alerts <alerts@hdfcbank.net>',
        subject: 'Transaction alert',
        body: buildBankTxBody('300.00', 'Store Three', 'REF0003'),
      },
      {
        id: 'msg-4',
        internalDate: now - 2 * hourMs,
        from: 'HDFC Alerts <alerts@hdfcbank.net>',
        subject: 'Transaction alert',
        body: buildBankTxBody('400.00', 'Store Four', 'REF0004'),
      },
    ];
    const harness = createFakeGmailHarness([messages], new Map(messages.map((m) => [m.id, m])));

    const result = await synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic');
    expect(result.insertedTransactions).toBe(4);
    expect(result.partial).toBe(false);
    expect(await listPendingTransactions(db)).toHaveLength(4);
    expect(harness.listedQueries[0]).toBe(
      buildGmailSupportedSendersQuery(
        Math.floor((now - 3 * dayMs - GMAIL_CHECKPOINT_OVERLAP_MS) / 1000),
      ),
    );
  });

  it('uses the rolling 7-day window for manual sync while advancing checkpoint safely', async () => {
    const messages: FakeMessage[] = [
      {
        id: 'manual-old',
        internalDate: now - 2.5 * dayMs,
        from: 'HDFC Alerts <alerts@hdfcbank.net>',
        subject: 'Transaction alert',
        body: buildBankTxBody('550.00', 'Old Shop', 'REFMANUAL1'),
      },
      {
        id: 'manual-new',
        internalDate: now - 1 * hourMs,
        from: 'HDFC Alerts <alerts@hdfcbank.net>',
        subject: 'Transaction alert',
        body: buildBankTxBody('750.00', 'New Shop', 'REFMANUAL2'),
      },
    ];
    const harness = createFakeGmailHarness([messages], new Map(messages.map((m) => [m.id, m])));

    const result = await synchronizeGmailTransactions(db, TEST_CONFIG, 'manual');
    expect(result.insertedTransactions).toBe(2);
    expect(result.partial).toBe(false);
    expect(harness.listedQueries[0]).toBe(
      buildGmailSupportedSendersQuery(Math.floor((now - GMAIL_MAX_LOOKBACK_MS) / 1000)),
    );

    const updated = await getGmailSyncState();
    expect(updated.checkpointAt).toBe(new Date(now).toISOString());
    expect(updated.lastSuccessfulAt).not.toBe(new Date(now - 3 * dayMs).toISOString());
  });

  it('uses the initial 7-day window for a fresh connection with no checkpoint', async () => {
    await saveGmailSyncState({
      ...DEFAULT_GMAIL_SYNC_STATE,
      account: { id: 'acct-1', email: 'user@example.com' },
      connectionId: 'conn-1',
      status: 'idle',
      checkpointAt: null,
      lastSuccessfulAt: null,
    });
    const harness = createFakeGmailHarness([[]], new Map());
    await synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic');
    expect(harness.listedQueries).toHaveLength(1);
    expect(harness.listedQueries[0]).toBe(
      buildGmailSupportedSendersQuery(Math.floor((now - GMAIL_MAX_LOOKBACK_MS) / 1000)),
    );
  });

  it('processes multiple messages across multiple Gmail pages', async () => {
    const page1: FakeMessage[] = [
      {
        id: 'p1-m1',
        internalDate: now - 2 * dayMs,
        from: 'HDFC Alerts <alerts@hdfcbank.net>',
        subject: 'Transaction alert',
        body: buildBankTxBody('111.00', 'Page One', 'REFP1M1'),
      },
    ];
    const page2: FakeMessage[] = [
      {
        id: 'p2-m1',
        internalDate: now - 1 * dayMs,
        from: 'HDFC Alerts <alerts@hdfcbank.net>',
        subject: 'Transaction alert',
        body: buildBankTxBody('222.00', 'Page Two', 'REFP2M1'),
      },
    ];
    createFakeGmailHarness([page1, page2], new Map([...page1, ...page2].map((m) => [m.id, m])));

    const result = await synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic');
    expect(result.discoveredMessages).toBe(2);
    expect(result.insertedTransactions).toBe(2);
  });

  it('holds checkpoint on unparseable bank email and moves to attention after bounded retries without blocking future sync', async () => {
    const unparseable: FakeMessage = {
      id: 'unparseable-1',
      internalDate: now - 2 * dayMs,
      from: 'HDFC Alerts <alerts@hdfcbank.net>',
      subject: 'Transaction alert',
      body: 'Thank you for banking with us. Details are formatted differently this time.',
    };
    const validNew: FakeMessage = {
      id: 'valid-new-1',
      internalDate: now - 1 * hourMs,
      from: 'HDFC Alerts <alerts@hdfcbank.net>',
      subject: 'Transaction alert',
      body: buildBankTxBody('999.00', 'Cafe Mocha', 'REFVALID999'),
    };
    createFakeGmailHarness(
      [[unparseable, validNew]],
      new Map([
        [unparseable.id, unparseable],
        [validNew.id, validNew],
      ]),
    );

    // Attempt 1: valid message inserted, unparseable durably queued for retry, checkpoint safely advances.
    const r1 = await synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic');
    expect(r1.insertedTransactions).toBe(1);
    expect(r1.retryPendingMessages).toBe(1);
    expect(r1.attentionMessages).toBe(0);
    expect(r1.partial).toBe(true);
    expect((await getGmailSyncState()).checkpointAt).toBe(new Date(now).toISOString());

    // Attempt 2: valid message deduplicated, unparseable still pending retry, checkpoint stays advanced.
    const r2 = await synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic');
    expect(r2.insertedTransactions).toBe(0);
    expect(r2.duplicateTransactions).toBe(1);
    expect(r2.retryPendingMessages).toBe(1);
    expect(r2.partial).toBe(true);
    expect((await getGmailSyncState()).checkpointAt).toBe(new Date(now).toISOString());

    // Attempt 3 (reaches GMAIL_MESSAGE_MAX_RETRY_ATTEMPTS): moves to 'attention', sync completes, checkpoint stays advanced.
    expect(GMAIL_MESSAGE_MAX_RETRY_ATTEMPTS).toBe(3);
    const r3 = await synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic');
    expect(r3.retryPendingMessages).toBe(0);
    expect(r3.attentionMessages).toBe(1);
    expect(r3.partial).toBe(false);
    expect((await getGmailSyncState()).checkpointAt).toBe(new Date(now).toISOString());
    expect(await listPendingTransactions(db)).toHaveLength(1);
  });

  it('does not block checkpoint advancement for confirmed irrelevant or non-bank emails', async () => {
    const messages: FakeMessage[] = [
      {
        id: 'promo-1',
        internalDate: now - 2 * dayMs,
        from: 'newsletter@example.com',
        subject: 'Weekly newsletter',
        body: 'Nothing here',
      },
      {
        id: 'otp-1',
        internalDate: now - 1 * dayMs,
        from: 'HDFC Alerts <alerts@hdfcbank.net>',
        subject: 'Your one-time password (OTP)',
        body: 'Your OTP is 123456',
      },
    ];
    createFakeGmailHarness([messages], new Map(messages.map((m) => [m.id, m])));

    const result = await synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic');
    expect(result.nonBankSendersSkipped).toBe(1);
    expect(result.filterRejectedMessages).toBe(1);
    expect(result.retryPendingMessages).toBe(0);
    expect(result.partial).toBe(false);
    expect((await getGmailSyncState()).checkpointAt).toBe(new Date(now).toISOString());
  });

  it('skips permanently deleted (404) messages without blocking synchronization', async () => {
    const deleted: FakeMessage = {
      id: 'deleted-404',
      internalDate: now - 2 * dayMs,
      from: 'HDFC Alerts <alerts@hdfcbank.net>',
      subject: 'Transaction alert',
      body: '',
      metadataStatus: 404,
    };
    createFakeGmailHarness([[deleted]], new Map([[deleted.id, deleted]]));

    const result = await synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic');
    expect(result.permanentlyDeletedSkipped).toBe(1);
    expect(result.failedMessages).toBe(0);
    expect(result.partial).toBe(false);
    expect((await getGmailSyncState()).checkpointAt).toBe(new Date(now).toISOString());
  });

  it('durably records transient server error across 3 cycle attempts and defers message for next cycle', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(now);
    try {
      const flaky: FakeMessage = {
        id: 'flaky-500',
        internalDate: now - 1 * dayMs,
        from: 'HDFC Alerts <alerts@hdfcbank.net>',
        subject: 'Transaction alert',
        body: buildBankTxBody('321.00', 'Flaky Store', 'REFFLAKY1'),
        fullStatus: 500,
      };
      createFakeGmailHarness([[flaky]], new Map([[flaky.id, flaky]]));

      const promise = synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic');
      // 3 total attempts: attempt 1 -> 10s -> attempt 2 -> 20s -> attempt 3
      await jest.advanceTimersByTimeAsync(10_000);
      await jest.advanceTimersByTimeAsync(20_000);
      const result = await promise;
      expect(result.failedMessages).toBe(1);
      expect(result.deferredMessages).toBe(1);
      expect(result.partial).toBe(true);
      const retryRows = await readRetryRows(db, 'conn-1');
      expect(retryRows).toHaveLength(1);
      expect(retryRows[0]?.status).toBe('deferred');
      // Safely accounted for in gmail_message_retry_state after 10s + 20s delays, so checkpoint advances to attempt 3 start.
      expect((await getGmailSyncState()).checkpointAt).toBe(new Date(now + 30_000).toISOString());
    } finally {
      jest.useRealTimers();
    }
  });

  it('coalesces simultaneous same-mode sync triggers onto one operation', async () => {
    const msg: FakeMessage = {
      id: 'coalesce-1',
      internalDate: now - 1 * hourMs,
      from: 'HDFC Alerts <alerts@hdfcbank.net>',
      subject: 'Transaction alert',
      body: buildBankTxBody('50.00', 'Tea Shop', 'REFCOAL1'),
    };
    const harness = createFakeGmailHarness([[msg]], new Map([[msg.id, msg]]));

    const [r1, r2] = await Promise.all([
      synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic'),
      synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic'),
    ]);
    expect(r1).toEqual(r2);
    // Single sync issues exactly 1 incremental query (no 30-day recovery query).
    expect(harness.listedQueries).toHaveLength(1);
    expect(harness.listedQueries[0]).toBe(
      buildGmailSupportedSendersQuery(
        Math.floor((now - 3 * dayMs - GMAIL_CHECKPOINT_OVERLAP_MS) / 1000),
      ),
    );
  });

  it('never moves checkpoint backwards even if an older timestamp is present at completion', async () => {
    const futureCheckpoint = new Date(now - 10 * 60 * 1000).toISOString();
    await saveGmailSyncState({
      ...DEFAULT_GMAIL_SYNC_STATE,
      account: { id: 'acct-1', email: 'user@example.com' },
      connectionId: 'conn-1',
      status: 'completed',
      checkpointAt: futureCheckpoint,
      lastSuccessfulAt: futureCheckpoint,
    });
    const spy = jest.spyOn(Date, 'now');
    spy.mockReturnValue(now - 30 * 60 * 1000);
    // Use a valid checkpoint slightly before the mocked clock so getSyncStartTime accepts it,
    // then advance mock checkpoint during sync to simulate a newer checkpoint already saved.
    await saveGmailSyncState({
      ...DEFAULT_GMAIL_SYNC_STATE,
      account: { id: 'acct-1', email: 'user@example.com' },
      connectionId: 'conn-1',
      status: 'completed',
      checkpointAt: new Date(now - 60 * 60 * 1000).toISOString(),
      lastSuccessfulAt: new Date(now - 60 * 60 * 1000).toISOString(),
    });
    jest.spyOn(GoogleApiClient.prototype, 'requestJson').mockImplementation(async () => {
      const current = await getGmailSyncState();
      await saveGmailSyncState({
        ...current,
        checkpointAt: futureCheckpoint,
        lastSuccessfulAt: futureCheckpoint,
      });
      return { messages: [] };
    });

    await synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic');
    const finalState = await getGmailSyncState();
    expect(finalState.checkpointAt).toBe(futureCheckpoint);
  });

  it('picks up messages arriving during a sync on the next run using startedAt checkpoint boundary', async () => {
    const msgDuringSync: FakeMessage = {
      id: 'during-sync',
      internalDate: now + 5_000,
      from: 'HDFC Alerts <alerts@hdfcbank.net>',
      subject: 'Transaction alert',
      body: buildBankTxBody('420.00', 'Late Cafe', 'REFLATE420'),
    };
    createFakeGmailHarness([[]], new Map());
    await synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic');
    expect((await getGmailSyncState()).checkpointAt).toBe(new Date(now).toISOString());

    // Advance clock past message arrival; next sync starts from previous startedAt (now) and picks it up.
    jest.spyOn(Date, 'now').mockReturnValue(now + 60_000);
    createFakeGmailHarness([[msgDuringSync]], new Map([[msgDuringSync.id, msgDuringSync]]));
    const second = await synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic');
    expect(second.insertedTransactions).toBe(1);
  });

  it('deduplicates already-imported transactions when re-scanned', async () => {
    const msg: FakeMessage = {
      id: 'dup-1',
      internalDate: now - 2 * dayMs,
      from: 'HDFC Alerts <alerts@hdfcbank.net>',
      subject: 'Transaction alert',
      body: buildBankTxBody('640.00', 'Book Shop', 'REFDUP640'),
    };
    const harness = createFakeGmailHarness([[msg]], new Map([[msg.id, msg]]));

    const first = await synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic');
    expect(first.insertedTransactions).toBe(1);
    expect(first.duplicateTransactions).toBe(0);

    // Roll back checkpoint manually to force re-scan of the exact same message.
    await saveGmailSyncState({
      ...(await getGmailSyncState()),
      checkpointAt: new Date(now - 3 * dayMs).toISOString(),
    });
    harness.spy.mockClear();
    const second = await synchronizeGmailTransactions(db, TEST_CONFIG, 'manual');
    expect(second.insertedTransactions).toBe(0);
    expect(second.duplicateTransactions).toBe(1);
    expect(await listPendingTransactions(db)).toHaveLength(1);
  });

  it('processes the exact same set of messages for both automatic and manual modes', async () => {
    const messages: FakeMessage[] = [
      {
        id: 'same-1',
        internalDate: now - 2 * dayMs,
        from: 'HDFC Alerts <alerts@hdfcbank.net>',
        subject: 'Transaction alert',
        body: buildBankTxBody('120.00', 'Alpha', 'REFSAME1'),
      },
      {
        id: 'same-2',
        internalDate: now - 1 * dayMs,
        from: 'HDFC Alerts <alerts@hdfcbank.net>',
        subject: 'Transaction alert',
        body: buildBankTxBody('240.00', 'Beta', 'REFSAME2'),
      },
    ];
    const autoHarness = createFakeGmailHarness([messages], new Map(messages.map((m) => [m.id, m])));
    const autoResult = await synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic');
    const autoIds = [...autoHarness.requestedMessageIds];

    // Fresh DB and checkpoint for manual run with identical starting state.
    const manualDb = await createSqlJsClient();
    await migrate(manualDb);
    await seedIfEmpty(manualDb);
    await saveGmailSyncState({
      ...DEFAULT_GMAIL_SYNC_STATE,
      account: { id: 'acct-1', email: 'user@example.com' },
      connectionId: 'conn-1',
      status: 'completed',
      checkpointAt: new Date(now - 3 * dayMs).toISOString(),
      lastSuccessfulAt: new Date(now - 3 * dayMs).toISOString(),
    });
    const manualHarness = createFakeGmailHarness(
      [messages],
      new Map(messages.map((m) => [m.id, m])),
    );
    const manualResult = await synchronizeGmailTransactions(manualDb, TEST_CONFIG, 'manual');

    expect(autoHarness.listedQueries[0]).toBe(
      buildGmailSupportedSendersQuery(
        Math.floor((now - 3 * dayMs - GMAIL_CHECKPOINT_OVERLAP_MS) / 1000),
      ),
    );
    expect(manualHarness.listedQueries[0]).toBe(
      buildGmailSupportedSendersQuery(Math.floor((now - GMAIL_MAX_LOOKBACK_MS) / 1000)),
    );
    expect(manualHarness.requestedMessageIds).toEqual(autoIds);
    expect(manualResult.insertedTransactions).toBe(autoResult.insertedTransactions);
    expect(manualResult.discoveredMessages).toBe(autoResult.discoveredMessages);
    expect(manualResult.partial).toBe(autoResult.partial);
  });

  async function seedRetryRows(
    targetDb: DbClient,
    connectionId: string,
    entries: {
      messageId: string;
      reason: string;
      attempts: number;
      firstSeenAt: string;
      lastAttemptAt: string;
      status: 'pending_retry' | 'deferred' | 'attention' | 'expired';
      parserVersion?: number | null;
      internalDateMs?: number | null;
      nextEligibleAt?: string | null;
    }[],
  ): Promise<void> {
    for (const entry of entries) {
      await targetDb.run(
        `INSERT INTO gmail_message_retry_state (
           connection_id, message_id, reason, status, attempts, first_seen_at,
           last_attempt_at, next_eligible_at, parser_version, internal_date_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(connection_id, message_id) DO UPDATE SET
           reason = excluded.reason,
           status = excluded.status,
           attempts = excluded.attempts,
           first_seen_at = excluded.first_seen_at,
           last_attempt_at = excluded.last_attempt_at,
           next_eligible_at = excluded.next_eligible_at,
           parser_version = excluded.parser_version,
           internal_date_ms = excluded.internal_date_ms`,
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
  }

  async function readRetryRows(targetDb: DbClient, connectionId: string) {
    return targetDb.all<{
      connection_id: string;
      message_id: string;
      reason: string;
      status: string;
      attempts: number;
      first_seen_at: string;
      last_attempt_at: string;
      next_eligible_at: string | null;
      parser_version: number | null;
      internal_date_ms: number | null;
    }>(
      `SELECT connection_id, message_id, reason, status, attempts, first_seen_at,
              last_attempt_at, next_eligible_at, parser_version, internal_date_ms
       FROM gmail_message_retry_state
       WHERE connection_id = ?
       ORDER BY last_attempt_at DESC`,
      [connectionId],
    );
  }

  it('retains more than 200 unresolved retry/attention entries without silent eviction', async () => {
    const seeded = Array.from({ length: 205 }, (_, i) => {
      // Keep all 205 entries within the strict 7-day retention window (1–205 minutes ago).
      const timestampMs = now - (i + 1) * 60_000;
      const timestampIso = new Date(timestampMs).toISOString();
      return {
        messageId: `unresolved-${i}`,
        reason: 'unparsed',
        attempts: 3,
        firstSeenAt: timestampIso,
        lastAttemptAt: timestampIso,
        status: 'attention' as const,
        parserVersion: GMAIL_PARSER_VERSION,
        internalDateMs: timestampMs,
      };
    });
    await seedRetryRows(db, 'conn-1', seeded);
    createFakeGmailHarness([[]], new Map());

    const result = await synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic');
    expect(result.attentionMessages).toBe(205);
    const stored = await readRetryRows(db, 'conn-1');
    expect(stored).toHaveLength(205);
  });

  it('keeps retry state isolated per Gmail connection', async () => {
    const recentMs = now - 60 * 60_000;
    const recentIso = new Date(recentMs).toISOString();
    await seedRetryRows(db, 'conn-1', [
      {
        messageId: 'conn1-msg',
        reason: 'unparsed',
        attempts: 3,
        firstSeenAt: recentIso,
        lastAttemptAt: recentIso,
        status: 'attention',
        parserVersion: GMAIL_PARSER_VERSION,
        internalDateMs: recentMs,
      },
    ]);
    await seedRetryRows(db, 'conn-2', [
      {
        messageId: 'conn2-msg',
        reason: 'unparsed',
        attempts: 3,
        firstSeenAt: recentIso,
        lastAttemptAt: recentIso,
        status: 'attention',
        parserVersion: GMAIL_PARSER_VERSION,
        internalDateMs: recentMs,
      },
    ]);
    createFakeGmailHarness([[]], new Map());

    const result = await synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic');
    expect(result.attentionMessages).toBe(1);
    expect((await readRetryRows(db, 'conn-1')).map((r) => r.message_id)).toEqual(['conn1-msg']);
    expect((await readRetryRows(db, 'conn-2')).map((r) => r.message_id)).toEqual(['conn2-msg']);
  });

  it('purges expired retry entries older than 7 days before any API fetch or parser-version re-queue', async () => {
    const tenDaysAgo = new Date(now - 10 * dayMs).toISOString();
    await seedRetryRows(db, 'conn-1', [
      {
        messageId: 'old-pending-1',
        reason: 'unparsed',
        attempts: 1,
        firstSeenAt: tenDaysAgo,
        lastAttemptAt: tenDaysAgo,
        status: 'pending_retry',
        parserVersion: GMAIL_PARSER_VERSION,
        internalDateMs: now - 10 * dayMs,
      },
      {
        messageId: 'old-attention-1',
        reason: 'unparsed',
        attempts: 3,
        firstSeenAt: tenDaysAgo,
        lastAttemptAt: tenDaysAgo,
        status: 'attention',
        parserVersion: GMAIL_PARSER_VERSION - 1,
        internalDateMs: now - 10 * dayMs,
      },
    ]);
    const oldPendingMsg: FakeMessage = {
      id: 'old-pending-1',
      internalDate: now - 10 * dayMs,
      from: 'HDFC Alerts <alerts@hdfcbank.net>',
      subject: 'Transaction alert',
      body: buildBankTxBody('310.00', 'Old Pending', 'REFOLDPEND1'),
    };
    const oldAttentionMsg: FakeMessage = {
      id: 'old-attention-1',
      internalDate: now - 10 * dayMs,
      from: 'HDFC Alerts <alerts@hdfcbank.net>',
      subject: 'Transaction alert',
      body: buildBankTxBody('410.00', 'Old Attention', 'REFOLDATT1'),
    };
    const harness = createFakeGmailHarness(
      [[]],
      new Map([
        [oldPendingMsg.id, oldPendingMsg],
        [oldAttentionMsg.id, oldAttentionMsg],
      ]),
    );

    const autoRes = await synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic');
    expect(autoRes.insertedTransactions).toBe(0);
    expect(autoRes.attentionMessages).toBe(0);
    expect(autoRes.retryPendingMessages).toBe(0);
    expect(autoRes.partial).toBe(false);
    expect(harness.requestedMessageIds).toEqual([]);
    expect((await getGmailSyncState()).checkpointAt).toBe(new Date(now).toISOString());

    expect(await readRetryRows(db, 'conn-1')).toEqual([]);
  });

  it('automatically re-queues in-window attention entries written under an older parserVersion', async () => {
    const twoDaysAgoMs = now - 2 * dayMs;
    await seedRetryRows(db, 'conn-1', [
      {
        messageId: 'upgraded-parser-1',
        reason: 'unparsed',
        attempts: 3,
        firstSeenAt: new Date(twoDaysAgoMs).toISOString(),
        lastAttemptAt: new Date(twoDaysAgoMs).toISOString(),
        status: 'attention',
        parserVersion: GMAIL_PARSER_VERSION - 1,
        internalDateMs: twoDaysAgoMs,
      },
    ]);
    const recoveredMsg: FakeMessage = {
      id: 'upgraded-parser-1',
      internalDate: twoDaysAgoMs,
      from: 'HDFC Alerts <alerts@hdfcbank.net>',
      subject: 'Transaction alert',
      body: buildBankTxBody('880.00', 'Recovered Store', 'REFUPG880'),
    };
    createFakeGmailHarness([[]], new Map([[recoveredMsg.id, recoveredMsg]]));

    const res = await synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic');
    expect(res.insertedTransactions).toBe(1);
    expect(res.attentionMessages).toBe(0);
  });

  it('clamps checkpoint overlap and long inactivity strictly to the 7-day cutoff', async () => {
    // Checkpoint just 2 minutes inside 7 days: overlap must clamp to exactly 7 days.
    const nearCutoff = new Date(now - GMAIL_MAX_LOOKBACK_MS + 2 * 60_000).toISOString();
    await saveGmailSyncState({
      ...DEFAULT_GMAIL_SYNC_STATE,
      account: { id: 'acct-1', email: 'user@example.com' },
      connectionId: 'conn-1',
      status: 'completed',
      checkpointAt: nearCutoff,
      lastSuccessfulAt: nearCutoff,
    });
    const nearHarness = createFakeGmailHarness([[]], new Map());
    await synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic');
    expect(nearHarness.listedQueries).toEqual([
      buildGmailSupportedSendersQuery(Math.floor((now - GMAIL_MAX_LOOKBACK_MS) / 1000)),
    ]);

    // 45 days of inactivity: strictly clamped to 7 days.
    const longAgo = new Date(now - 45 * dayMs).toISOString();
    await saveGmailSyncState({
      ...DEFAULT_GMAIL_SYNC_STATE,
      account: { id: 'acct-1', email: 'user@example.com' },
      connectionId: 'conn-1',
      status: 'completed',
      checkpointAt: longAgo,
      lastSuccessfulAt: longAgo,
    });
    const longHarness = createFakeGmailHarness([[]], new Map());
    await synchronizeGmailTransactions(db, TEST_CONFIG, 'manual');
    expect(longHarness.listedQueries).toEqual([
      buildGmailSupportedSendersQuery(Math.floor((now - GMAIL_MAX_LOOKBACK_MS) / 1000)),
    ]);
  });

  it('falls back safely to the 7-day cutoff when checkpoint is in the future', async () => {
    const futureCheckpoint = new Date(now + 2 * dayMs).toISOString();
    await saveGmailSyncState({
      ...DEFAULT_GMAIL_SYNC_STATE,
      account: { id: 'acct-1', email: 'user@example.com' },
      connectionId: 'conn-1',
      status: 'completed',
      checkpointAt: futureCheckpoint,
      lastSuccessfulAt: futureCheckpoint,
    });
    const harness = createFakeGmailHarness([[]], new Map());
    const result = await synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic');
    expect(result.partial).toBe(false);
    expect(harness.listedQueries).toEqual([
      buildGmailSupportedSendersQuery(Math.floor((now - GMAIL_MAX_LOOKBACK_MS) / 1000)),
    ]);
  });

  it('keeps deferred transient entries deferred until nextEligibleAt, then allows one fresh retry cycle', async () => {
    const twoDaysAgoMs = now - 2 * dayMs;
    const futureEligibleIso = new Date(now + 6 * hourMs).toISOString();
    await seedRetryRows(db, 'conn-1', [
      {
        messageId: 'deferred-transient-1',
        reason: 'transient_api',
        attempts: 3,
        firstSeenAt: new Date(twoDaysAgoMs).toISOString(),
        lastAttemptAt: new Date(now - 60_000).toISOString(),
        status: 'deferred',
        parserVersion: GMAIL_PARSER_VERSION,
        internalDateMs: twoDaysAgoMs,
        nextEligibleAt: futureEligibleIso,
      },
    ]);
    const recoveredMsg: FakeMessage = {
      id: 'deferred-transient-1',
      internalDate: twoDaysAgoMs,
      from: 'HDFC Alerts <alerts@hdfcbank.net>',
      subject: 'Transaction alert',
      body: buildBankTxBody('450.00', 'Recovered Transient', 'REFDEF450'),
    };
    const earlyHarness = createFakeGmailHarness(
      [[recoveredMsg]],
      new Map([[recoveredMsg.id, recoveredMsg]]),
    );

    // Before nextEligibleAt: manual or automatic sync must NOT reset or fetch the deferred message.
    const earlyManual = await synchronizeGmailTransactions(db, TEST_CONFIG, 'manual');
    expect(earlyManual.insertedTransactions).toBe(0);
    expect(earlyHarness.requestedMessageIds).toEqual([]);
    const rowsAfterEarly = await readRetryRows(db, 'conn-1');
    expect(rowsAfterEarly[0]?.status).toBe('deferred');
    expect(rowsAfterEarly[0]?.attempts).toBe(3);
    expect(rowsAfterEarly[0]?.next_eligible_at).toBe(futureEligibleIso);

    // Advance clock to nextEligibleAt: entry becomes eligible for one fresh retry cycle and succeeds.
    jest.spyOn(Date, 'now').mockReturnValue(now + 6 * hourMs);
    createFakeGmailHarness([[]], new Map([[recoveredMsg.id, recoveredMsg]]));
    const eligibleRes = await synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic');
    expect(eligibleRes.insertedTransactions).toBe(1);
    expect(eligibleRes.retryPendingMessages).toBe(0);
    expect(eligibleRes.partial).toBe(false);
    expect(await readRetryRows(db, 'conn-1')).toEqual([]);
  });

  it('purges expired deferred entries regardless of a future nextEligibleAt', async () => {
    const tenDaysAgoMs = now - 10 * dayMs;
    await seedRetryRows(db, 'conn-1', [
      {
        messageId: 'expired-deferred-1',
        reason: 'transient_api',
        attempts: 3,
        firstSeenAt: new Date(tenDaysAgoMs).toISOString(),
        lastAttemptAt: new Date(now - hourMs).toISOString(),
        status: 'deferred',
        parserVersion: GMAIL_PARSER_VERSION,
        internalDateMs: tenDaysAgoMs,
        nextEligibleAt: new Date(now + 6 * hourMs).toISOString(),
      },
    ]);
    const harness = createFakeGmailHarness([[]], new Map());
    await synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic');
    expect(harness.requestedMessageIds).toEqual([]);
    expect(await readRetryRows(db, 'conn-1')).toEqual([]);
  });

  it('enforces exactly 3 total cycle attempts with 10s/20s retry delays', () => {
    expect(GMAIL_MAX_CYCLE_ATTEMPTS).toBe(3);
    expect(GMAIL_CYCLE_RETRY_DELAYS_MS).toEqual([10_000, 20_000]);
  });

  it('fails safely when loading retry state fails without overwriting it or advancing checkpoint', async () => {
    const initialCheckpoint = new Date(now - 3 * dayMs).toISOString();
    const recentMs = now - hourMs;
    const recentIso = new Date(recentMs).toISOString();
    await seedRetryRows(db, 'conn-1', [
      {
        messageId: 'existing-retry-1',
        reason: 'unparsed',
        attempts: 1,
        firstSeenAt: recentIso,
        lastAttemptAt: recentIso,
        status: 'pending_retry',
        parserVersion: GMAIL_PARSER_VERSION,
        internalDateMs: recentMs,
      },
    ]);
    createFakeGmailHarness([[]], new Map());
    const originalAll = db.all.bind(db);
    jest.spyOn(db, 'all').mockImplementation(async (sql, params) => {
      if (sql.includes('FROM gmail_message_retry_state')) {
        throw new Error('Retry state read failed');
      }
      return originalAll(sql, params);
    });

    await expect(synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic')).rejects.toThrow(
      'Retry state read failed',
    );
    jest.restoreAllMocks();
    const stored = await readRetryRows(db, 'conn-1');
    expect(stored).toHaveLength(1);
    expect(stored[0]?.message_id).toBe('existing-retry-1');
    const state = await getGmailSyncState();
    expect(state.checkpointAt).toBe(initialCheckpoint);
  });

  it('does not advance checkpoint when persisting retry state fails', async () => {
    const initialCheckpoint = new Date(now - 3 * dayMs).toISOString();
    const unparseable: FakeMessage = {
      id: 'persist-fail-1',
      internalDate: now - 1 * hourMs,
      from: 'HDFC Alerts <alerts@hdfcbank.net>',
      subject: 'Transaction alert',
      body: 'No recognizable amount format here.',
    };
    createFakeGmailHarness([[unparseable]], new Map([[unparseable.id, unparseable]]));
    const originalWithTx = db.withExclusiveTransaction.bind(db);
    jest.spyOn(db, 'withExclusiveTransaction').mockImplementation(async (callback) =>
      originalWithTx(async (txDb) => {
        const originalTxRun = txDb.run.bind(txDb);
        jest.spyOn(txDb, 'run').mockImplementation(async (sql, params) => {
          if (sql.includes('INSERT INTO gmail_message_retry_state')) {
            throw new Error('Disk full');
          }
          return originalTxRun(sql, params);
        });
        return callback(txDb);
      }),
    );

    await expect(synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic')).rejects.toThrow(
      'Disk full',
    );
    expect((await getGmailSyncState()).checkpointAt).toBe(initialCheckpoint);
  });

  it('treats mixed transaction/non-transaction subjects as eligible rather than permanently irrelevant', () => {
    expect(
      isConfirmedNonTransactionGmailEmail(
        'alerts@hdfcbank.net',
        'Transaction alert: INR 500 spent - share your feedback',
      ),
    ).toBe(false);
    expect(
      isLikelyGmailTransactionEmail('alerts@hdfcbank.net', 'Payment alert with cashback offer'),
    ).toBe(true);
    expect(
      isLikelyGmailTransactionEmail(
        'alerts@hdfcbank.net',
        'Card transaction - discount information',
      ),
    ).toBe(true);
    expect(
      isConfirmedNonTransactionGmailEmail('alerts@hdfcbank.net', 'Your monthly statement is ready'),
    ).toBe(true);
  });

  describe('HDFC alerts@hdfcbank.bank.in recent UPI txn regression', () => {
    const hdfcNow = Date.parse('2026-12-31T04:08:46.000Z'); // 2026-12-31T09:38:46+05:30
    const tenMinAgo = hdfcNow - 10 * 60 * 1000;
    const hdfcSender = 'alerts@hdfcbank.bank.in';
    const hdfcSubject = 'You have done a UPI txn. Check details!';
    const hdfcPlainBody = [
      'Dear Customer,',
      '',
      'Greetings from HDFC Bank!',
      '',
      'Rs.4500.00 is debited from your account ending 0662 towards VPA *******hood@ybl (AKSHAY BABURAO DHOOD) on 31-12-26.',
      '',
      'UPI transaction reference no.: 925981121447.',
      '',
      'If you did not authorize this transaction, please report it immediately.',
      '',
      'Warm regards,',
      'HDFC Bank',
    ].join('\n');
    const hdfcHtmlBody = [
      '<html><body>',
      '<p>Dear Customer,</p>',
      '<p>Greetings from HDFC Bank!</p>',
      '<p>Rs.4500.00 is debited from your account ending 0662 towards VPA *******hood@ybl (AKSHAY BABURAO DHOOD) on 31-12-26.</p>',
      '<p>UPI transaction reference no.: 925981121447.</p>',
      '<p>If you did not authorize this transaction, please report it immediately.</p>',
      '<p>Warm regards,<br/>HDFC Bank</p>',
      '</body></html>',
    ].join('');

    beforeEach(async () => {
      jest.spyOn(Date, 'now').mockReturnValue(hdfcNow);
      await saveGmailSyncState({
        ...DEFAULT_GMAIL_SYNC_STATE,
        account: { id: 'acct-1', email: 'user@example.com' },
        connectionId: 'conn-1',
        status: 'completed',
        checkpointAt: new Date(hdfcNow - 6 * hourMs).toISOString(),
        lastSuccessfulAt: new Date(hdfcNow - 6 * hourMs).toISOString(),
      });
    });

    it('discovers, processes, and parses a plain-text HDFC UPI email received 10 minutes before sync', async () => {
      const msg: FakeMessage = {
        id: 'hdfc-upi-plain-1',
        internalDate: tenMinAgo,
        from: hdfcSender,
        subject: hdfcSubject,
        body: hdfcPlainBody,
      };
      const harness = createFakeGmailHarness([[msg]], new Map([[msg.id, msg]]));

      const result = await synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic');
      expect(harness.listedQueries[0]).toBe(
        buildGmailSupportedSendersQuery(
          Math.floor((hdfcNow - 6 * hourMs - GMAIL_CHECKPOINT_OVERLAP_MS) / 1000),
        ),
      );
      expect(result.discoveredMessages).toBe(1);
      expect(result.parsedTransactions).toBe(1);
      expect(result.insertedTransactions).toBe(1);
      expect(result.duplicateTransactions).toBe(0);
      expect(result.partial).toBe(false);

      const pending = await listPendingTransactions(db);
      expect(pending).toHaveLength(1);
      expect(pending[0]).toMatchObject({
        type: 'expense',
        amountPaise: 450000,
        localDate: '2026-12-31',
        merchant: 'AKSHAY BABURAO DHOOD',
        paymentMethod: 'upi',
        maskedAccount: 'XXXX0662',
        institutionCode: 'HDFC',
      });
    });

    it('discovers and parses the same HDFC UPI email when delivered as HTML only', async () => {
      const msg: FakeMessage = {
        id: 'hdfc-upi-html-1',
        internalDate: tenMinAgo,
        from: hdfcSender,
        subject: hdfcSubject,
        body: hdfcHtmlBody,
      };
      jest
        .spyOn(GoogleApiClient.prototype, 'requestJson')
        .mockImplementation(async (url: string) => {
          const parsed = new URL(url);
          if (parsed.pathname === '/gmail/v1/users/me/messages') {
            return { messages: [{ id: msg.id }] };
          }
          const format = parsed.searchParams.get('format');
          if (format === 'metadata') {
            return {
              id: msg.id,
              labelIds: ['INBOX'],
              internalDate: String(msg.internalDate),
              payload: {
                mimeType: 'multipart/alternative',
                headers: [
                  { name: 'From', value: msg.from },
                  { name: 'Subject', value: msg.subject },
                ],
              },
            };
          }
          return {
            id: msg.id,
            labelIds: ['INBOX'],
            internalDate: String(msg.internalDate),
            payload: {
              mimeType: 'text/html',
              body: { data: toBase64Url(msg.body) },
            },
          };
        });

      const result = await synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic');
      expect(result.insertedTransactions).toBe(1);
      const pending = await listPendingTransactions(db);
      expect(pending).toHaveLength(1);
      expect(pending[0]).toMatchObject({
        type: 'expense',
        amountPaise: 450000,
        localDate: '2026-12-31',
        merchant: 'AKSHAY BABURAO DHOOD',
        maskedAccount: 'XXXX0662',
        institutionCode: 'HDFC',
      });
    });

    it('remains idempotent on repeated sync and skips duplicates matching an existing pending transaction', async () => {
      const msg: FakeMessage = {
        id: 'hdfc-upi-dup-pending',
        internalDate: tenMinAgo,
        from: hdfcSender,
        subject: hdfcSubject,
        body: hdfcPlainBody,
      };
      createFakeGmailHarness([[msg]], new Map([[msg.id, msg]]));

      const first = await synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic');
      expect(first.insertedTransactions).toBe(1);

      const second = await synchronizeGmailTransactions(db, TEST_CONFIG, 'manual');
      expect(second.insertedTransactions).toBe(0);
      expect(second.duplicateTransactions).toBe(1);
      expect(await listPendingTransactions(db)).toHaveLength(1);
    });

    it('does not insert a duplicate pending transaction when a matching ledger transaction exists', async () => {
      const { fingerprintReference } = await import('../src/services/referenceFingerprint');
      const refFingerprints = await fingerprintReference('925981121447');
      await db.run(
        `INSERT INTO transactions (
          id, type, amount_paise, category_id, account_id, counterparty_account_id,
          payment_method, local_date, local_time, transaction_datetime, note, merchant,
          linked_transaction_id, source_fingerprint, reference_hmac, dedupe_key,
          created_at, updated_at
        ) VALUES (?, 'expense', 450000, NULL, NULL, NULL, 'upi', '2026-12-31', NULL, '2026-12-31T00:00:00', NULL, 'AKSHAY BABURAO DHOOD', NULL, 'existing-ledger-fp', ?, ?, '2026-12-31T03:58:46.000Z', '2026-12-31T03:58:46.000Z')`,
        ['ledger-hdfc-1', refFingerprints.referenceHmac, `ref:${refFingerprints.referenceHmac}`],
      );

      const msg: FakeMessage = {
        id: 'hdfc-upi-dup-ledger',
        internalDate: tenMinAgo,
        from: hdfcSender,
        subject: hdfcSubject,
        body: hdfcPlainBody,
      };
      createFakeGmailHarness([[msg]], new Map([[msg.id, msg]]));

      const result = await synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic');
      expect(result.insertedTransactions).toBe(0);
      expect(result.duplicateTransactions).toBe(1);
      expect(await listPendingTransactions(db)).toHaveLength(0);
    });

    it('does not treat same amount with a different UPI reference as a duplicate', async () => {
      const msgOne: FakeMessage = {
        id: 'hdfc-upi-ref-1',
        internalDate: tenMinAgo,
        from: hdfcSender,
        subject: hdfcSubject,
        body: hdfcPlainBody,
      };
      const msgTwo: FakeMessage = {
        id: 'hdfc-upi-ref-2',
        internalDate: tenMinAgo + 60_000,
        from: hdfcSender,
        subject: hdfcSubject,
        body: hdfcPlainBody.replace('925981121447', '925981121448'),
      };
      createFakeGmailHarness(
        [[msgOne, msgTwo]],
        new Map([
          [msgOne.id, msgOne],
          [msgTwo.id, msgTwo],
        ]),
      );

      const result = await synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic');
      expect(result.insertedTransactions).toBe(2);
      expect(result.duplicateTransactions).toBe(0);
      expect(await listPendingTransactions(db)).toHaveLength(2);
    });
  });

  describe('cycle retry controller, checkpoint safety, and 7-day cutoff', () => {
    it('retries transient cycle errors exactly 3 total times with 10s and 20s delays and keeps checkpoint unchanged on final failure', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(now);
      try {
        const initialCheckpoint = new Date(now - 3 * dayMs).toISOString();
        const initialSuccess = new Date(now - 3 * dayMs).toISOString();
        await saveGmailSyncState({
          ...DEFAULT_GMAIL_SYNC_STATE,
          account: { id: 'g-1', email: 'user@example.com' },
          connectionId: 'conn-1',
          checkpointAt: initialCheckpoint,
          lastSuccessfulAt: initialSuccess,
          status: 'idle',
        });

        let attempts = 0;
        jest.spyOn(GoogleApiClient.prototype, 'requestJson').mockImplementation(async () => {
          attempts += 1;
          throw new GoogleApiError('network', 'Network down', undefined, true);
        });

        const promise = synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic');
        // Attach rejection handler immediately to avoid unhandled rejection warning with fake timers.
        const caught = promise.then(
          () => null,
          (error: unknown) => error,
        );

        await jest.advanceTimersByTimeAsync(0);
        expect(attempts).toBe(1);

        await jest.advanceTimersByTimeAsync(9_999);
        expect(attempts).toBe(1);
        await jest.advanceTimersByTimeAsync(1);
        expect(attempts).toBe(2);

        await jest.advanceTimersByTimeAsync(19_999);
        expect(attempts).toBe(2);
        await jest.advanceTimersByTimeAsync(1);
        expect(attempts).toBe(3);

        // No 4th attempt even after advancing further.
        await jest.advanceTimersByTimeAsync(60_000);
        expect(attempts).toBe(3);

        const err = await caught;
        expect(err).toBeInstanceOf(GoogleApiError);

        const after = await getGmailSyncState();
        expect(after.checkpointAt).toBe(initialCheckpoint);
        expect(after.lastSuccessfulAt).toBe(initialSuccess);
        expect(after.lastCycleCompletedAt).toBeTruthy();
        expect(after.lastCycleOutcome).toBe('failed');
        expect(after.nextScheduledAt).toBeTruthy();
      } finally {
        jest.useRealTimers();
      }
    });

    it('stops retrying when attempt 2 succeeds and advances both cycle clock and checkpoint', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(now);
      try {
        const initialCheckpoint = new Date(now - 3 * dayMs).toISOString();
        await saveGmailSyncState({
          ...DEFAULT_GMAIL_SYNC_STATE,
          account: { id: 'g-1', email: 'user@example.com' },
          connectionId: 'conn-1',
          checkpointAt: initialCheckpoint,
          lastSuccessfulAt: initialCheckpoint,
          status: 'idle',
        });

        let listCalls = 0;
        jest.spyOn(GoogleApiClient.prototype, 'requestJson').mockImplementation(async () => {
          listCalls += 1;
          if (listCalls === 1) {
            throw new GoogleApiError('network', 'Temporary outage', undefined, true);
          }
          return { messages: [] };
        });

        const promise = synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic');
        await jest.advanceTimersByTimeAsync(0);
        expect(listCalls).toBe(1);

        await jest.advanceTimersByTimeAsync(10_000);
        const result = await promise;
        expect(listCalls).toBe(2);
        expect(result.partial).toBe(false);

        const after = await getGmailSyncState();
        expect(after.checkpointAt).not.toBe(initialCheckpoint);
        expect(after.lastCycleCompletedAt).toBeTruthy();
        expect(after.lastCycleOutcome).toBe('completed');
      } finally {
        jest.useRealTimers();
      }
    });

    it('aborts immediately with zero retries on GoogleReauthorizationRequiredError', async () => {
      const { GoogleReauthorizationRequiredError } =
        await import('../src/core/google/googleTokenManager');
      const initialCheckpoint = new Date(now - 3 * dayMs).toISOString();
      await saveGmailSyncState({
        ...DEFAULT_GMAIL_SYNC_STATE,
        account: { id: 'g-1', email: 'user@example.com' },
        connectionId: 'conn-1',
        checkpointAt: initialCheckpoint,
        lastSuccessfulAt: initialCheckpoint,
        status: 'idle',
      });

      let calls = 0;
      jest.spyOn(GoogleApiClient.prototype, 'requestJson').mockImplementation(async () => {
        calls += 1;
        throw new GoogleReauthorizationRequiredError('Token revoked');
      });

      await expect(synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic')).rejects.toThrow(
        GoogleReauthorizationRequiredError,
      );
      expect(calls).toBe(1);
      const after = await getGmailSyncState();
      expect(after.status).toBe('reconnect_required');
      expect(after.checkpointAt).toBe(initialCheckpoint);
    });

    it('advances checkpoint when a malformed email is durably saved in gmail_message_retry_state', async () => {
      const initialCheckpoint = new Date(now - 3 * dayMs).toISOString();
      await saveGmailSyncState({
        ...DEFAULT_GMAIL_SYNC_STATE,
        account: { id: 'g-1', email: 'user@example.com' },
        connectionId: 'conn-1',
        checkpointAt: initialCheckpoint,
        lastSuccessfulAt: initialCheckpoint,
        status: 'idle',
      });

      const malformed: FakeMessage = {
        id: 'malformed-durable-1',
        internalDate: now - hourMs,
        from: 'HDFC Alerts <alerts@hdfcbank.net>',
        subject: 'Transaction alert',
        body: 'Thank you for banking with us. Details are formatted differently this time.',
      };
      createFakeGmailHarness([[malformed]], new Map([[malformed.id, malformed]]));

      const result = await synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic');
      expect(result.retryPendingMessages).toBe(1);
      expect(await readRetryRows(db, 'conn-1')).toHaveLength(1);

      const after = await getGmailSyncState();
      expect(after.checkpointAt).not.toBe(initialCheckpoint);
      expect(after.lastCycleCompletedAt).toBeTruthy();
    });

    it('does not advance checkpoint when pending transaction insertion fails', async () => {
      const initialCheckpoint = new Date(now - 3 * dayMs).toISOString();
      await saveGmailSyncState({
        ...DEFAULT_GMAIL_SYNC_STATE,
        account: { id: 'g-1', email: 'user@example.com' },
        connectionId: 'conn-1',
        checkpointAt: initialCheckpoint,
        lastSuccessfulAt: initialCheckpoint,
        status: 'idle',
      });

      const validMsg: FakeMessage = {
        id: 'insert-fail-1',
        internalDate: now - hourMs,
        from: 'HDFC Bank InstaAlerts <alerts@hdfcbank.bank.in>',
        subject: 'View: Account update for your HDFC Bank A/c',
        body: 'Rs.100.00 has been debited from account **1234 to VPA test@upi on 31-12-26. Your UPI transaction reference number is 999999999999.',
      };
      createFakeGmailHarness([[validMsg]], new Map([[validMsg.id, validMsg]]));

      const originalWithTx = db.withExclusiveTransaction.bind(db);
      jest.spyOn(db, 'withExclusiveTransaction').mockImplementation(async (callback) =>
        originalWithTx(async (txDb) => {
          const originalTxRun = txDb.run.bind(txDb);
          jest.spyOn(txDb, 'run').mockImplementation(async (sql, params) => {
            if (sql.includes('INSERT INTO pending_transactions')) {
              throw new Error('Pending insert failed');
            }
            return originalTxRun(sql, params);
          });
          return callback(txDb);
        }),
      );

      await expect(synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic')).rejects.toThrow(
        'Pending insert failed',
      );
      const after = await getGmailSyncState();
      expect(after.checkpointAt).toBe(initialCheckpoint);
      expect(after.lastSuccessfulAt).toBe(initialCheckpoint);
    });
  });
});
