import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import type { DbClient } from '../src/core/database/connection/adapter';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import { listPendingTransactions } from '../src/core/database/repositories/smsReview';
import { GoogleApiClient, GoogleApiError } from '../src/core/google/googleApiClient';
import type { GoogleOAuthConfig } from '../src/core/google/googleOAuthConfig';
import {
  GMAIL_INITIAL_LOOKBACK_MS,
  GMAIL_MAX_LOOKBACK_MS,
  GMAIL_MESSAGE_MAX_RETRY_ATTEMPTS,
  GMAIL_RECOVERY_LOOKBACK_MS,
  GmailRetryStateCorruptError,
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
      status: 'success',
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
      `after:${Math.floor((now - 3 * dayMs) / 1000) - 1} {in:inbox in:trash}`,
    );
  });

  it('uses the same checkpoint, catch-up window, and checkpoint advancement for manual sync', async () => {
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
      `after:${Math.floor((now - 3 * dayMs) / 1000) - 1} {in:inbox in:trash}`,
    );

    const updated = await getGmailSyncState();
    expect(updated.checkpointAt).toBe(new Date(now).toISOString());
    expect(updated.lastSuccessfulAt).not.toBe(new Date(now - 3 * dayMs).toISOString());
  });

  it('uses the full 7-day initial lookback when no checkpoint exists', async () => {
    expect(GMAIL_INITIAL_LOOKBACK_MS).toBe(GMAIL_MAX_LOOKBACK_MS);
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
    expect(harness.listedQueries[0]).toBe(
      `after:${Math.floor((now - GMAIL_MAX_LOOKBACK_MS) / 1000) - 1} {in:inbox in:trash}`,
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
    const initialCheckpoint = new Date(now - 3 * dayMs).toISOString();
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

    // Attempt 1: valid message inserted, unparseable queued for retry, checkpoint held.
    const r1 = await synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic');
    expect(r1.insertedTransactions).toBe(1);
    expect(r1.retryPendingMessages).toBe(1);
    expect(r1.attentionMessages).toBe(0);
    expect(r1.partial).toBe(true);
    expect((await getGmailSyncState()).checkpointAt).toBe(initialCheckpoint);

    // Attempt 2: valid message deduplicated, unparseable still pending retry, checkpoint held.
    const r2 = await synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic');
    expect(r2.insertedTransactions).toBe(0);
    expect(r2.duplicateTransactions).toBe(1);
    expect(r2.retryPendingMessages).toBe(1);
    expect(r2.partial).toBe(true);
    expect((await getGmailSyncState()).checkpointAt).toBe(initialCheckpoint);

    // Attempt 3 (reaches GMAIL_MESSAGE_MAX_RETRY_ATTEMPTS): moves to 'attention', sync completes, checkpoint advances.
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

  it('keeps checkpoint on transient server error so the message is retried', async () => {
    const initialCheckpoint = new Date(now - 3 * dayMs).toISOString();
    const flaky: FakeMessage = {
      id: 'flaky-500',
      internalDate: now - 1 * dayMs,
      from: 'HDFC Alerts <alerts@hdfcbank.net>',
      subject: 'Transaction alert',
      body: buildBankTxBody('321.00', 'Flaky Store', 'REFFLAKY1'),
      fullStatus: 500,
    };
    createFakeGmailHarness([[flaky]], new Map([[flaky.id, flaky]]));

    const result = await synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic');
    expect(result.failedMessages).toBe(1);
    expect(result.retryPendingMessages).toBe(1);
    expect(result.partial).toBe(true);
    expect((await getGmailSyncState()).checkpointAt).toBe(initialCheckpoint);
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
    // Single sync issues 1 incremental query + 1 initial 30-day recovery query (not duplicated by the 2nd caller).
    expect(harness.listedQueries).toHaveLength(2);
    expect(harness.listedQueries[0]).toBe(
      `after:${Math.floor((now - 3 * dayMs) / 1000) - 1} {in:inbox in:trash}`,
    );
    expect(harness.listedQueries[1]).toBe(
      `after:${Math.floor((now - GMAIL_RECOVERY_LOOKBACK_MS) / 1000) - 1} {in:inbox in:trash}`,
    );
  });

  it('never moves checkpoint backwards even if an older timestamp is present at completion', async () => {
    const futureCheckpoint = new Date(now - 10 * 60 * 1000).toISOString();
    await saveGmailSyncState({
      ...DEFAULT_GMAIL_SYNC_STATE,
      account: { id: 'acct-1', email: 'user@example.com' },
      connectionId: 'conn-1',
      status: 'success',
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
      status: 'success',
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
    const autoQuery = autoHarness.listedQueries[0];
    const autoIds = [...autoHarness.requestedMessageIds];

    // Fresh DB and checkpoint for manual run with identical starting state.
    const manualDb = await createSqlJsClient();
    await migrate(manualDb);
    await seedIfEmpty(manualDb);
    await saveGmailSyncState({
      ...DEFAULT_GMAIL_SYNC_STATE,
      account: { id: 'acct-1', email: 'user@example.com' },
      connectionId: 'conn-1',
      status: 'success',
      checkpointAt: new Date(now - 3 * dayMs).toISOString(),
      lastSuccessfulAt: new Date(now - 3 * dayMs).toISOString(),
    });
    const manualHarness = createFakeGmailHarness(
      [messages],
      new Map(messages.map((m) => [m.id, m])),
    );
    const manualResult = await synchronizeGmailTransactions(manualDb, TEST_CONFIG, 'manual');

    expect(manualHarness.listedQueries[0]).toBe(autoQuery);
    expect(manualHarness.requestedMessageIds).toEqual(autoIds);
    expect(manualResult.insertedTransactions).toBe(autoResult.insertedTransactions);
    expect(manualResult.discoveredMessages).toBe(autoResult.discoveredMessages);
    expect(manualResult.partial).toBe(autoResult.partial);
  });

  it('retains more than 200 unresolved retry/attention entries without silent eviction', async () => {
    const seeded = Array.from({ length: 205 }, (_, i) => ({
      messageId: `unresolved-${i}`,
      reason: 'unparsed',
      attempts: 3,
      firstSeenAt: new Date(now - (i + 1) * hourMs).toISOString(),
      lastAttemptAt: new Date(now - (i + 1) * hourMs).toISOString(),
      status: 'attention',
      parserVersion: GMAIL_PARSER_VERSION,
    }));
    await db.run(
      `INSERT INTO app_settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      ['gmail_msg_retry_state:conn-1', JSON.stringify(seeded)],
    );
    createFakeGmailHarness([[]], new Map());

    const result = await synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic');
    expect(result.attentionMessages).toBe(205);
    const stored = await db.get<{ value: string }>('SELECT value FROM app_settings WHERE key = ?', [
      'gmail_msg_retry_state:conn-1',
    ]);
    const parsed = JSON.parse(stored?.value ?? '[]') as { messageId: string }[];
    expect(parsed).toHaveLength(205);
  });

  it('retains pending_retry and attention entries beyond 7 days and allows manual attention reprocessing', async () => {
    const tenDaysAgo = new Date(now - 10 * dayMs).toISOString();
    await db.run(
      `INSERT INTO app_settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      [
        'gmail_msg_retry_state:conn-1',
        JSON.stringify([
          {
            messageId: 'old-pending-1',
            reason: 'unparsed',
            attempts: 1,
            firstSeenAt: tenDaysAgo,
            lastAttemptAt: tenDaysAgo,
            status: 'pending_retry',
            parserVersion: GMAIL_PARSER_VERSION,
          },
          {
            messageId: 'old-attention-1',
            reason: 'unparsed',
            attempts: 3,
            firstSeenAt: tenDaysAgo,
            lastAttemptAt: tenDaysAgo,
            status: 'attention',
            parserVersion: GMAIL_PARSER_VERSION,
          },
        ]),
      ],
    );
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
    createFakeGmailHarness(
      [[]],
      new Map([
        [oldPendingMsg.id, oldPendingMsg],
        [oldAttentionMsg.id, oldAttentionMsg],
      ]),
    );

    // Automatic sync processes the 10-day-old pending_retry directly by ID and preserves attention entry.
    const autoRes = await synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic');
    expect(autoRes.insertedTransactions).toBe(1);
    expect(autoRes.attentionMessages).toBe(1);
    expect(autoRes.retryPendingMessages).toBe(0);

    // Manual sync explicitly reprocesses the retained 10-day-old attention entry.
    const manualRes = await synchronizeGmailTransactions(db, TEST_CONFIG, 'manual');
    expect(manualRes.insertedTransactions).toBe(1);
    expect(manualRes.attentionMessages).toBe(0);
    expect(await listPendingTransactions(db)).toHaveLength(2);
  });

  it('automatically re-queues attention entries written under an older parserVersion', async () => {
    const oldEntry = [
      {
        messageId: 'upgraded-parser-1',
        reason: 'unparsed',
        attempts: 3,
        firstSeenAt: new Date(now - 10 * dayMs).toISOString(),
        lastAttemptAt: new Date(now - 10 * dayMs).toISOString(),
        status: 'attention',
        parserVersion: GMAIL_PARSER_VERSION - 1,
      },
    ];
    await db.run(
      `INSERT INTO app_settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      ['gmail_msg_retry_state:conn-1', JSON.stringify(oldEntry)],
    );
    const recoveredMsg: FakeMessage = {
      id: 'upgraded-parser-1',
      internalDate: now - 10 * dayMs,
      from: 'HDFC Alerts <alerts@hdfcbank.net>',
      subject: 'Transaction alert',
      body: buildBankTxBody('880.00', 'Recovered Store', 'REFUPG880'),
    };
    createFakeGmailHarness([[]], new Map([[recoveredMsg.id, recoveredMsg]]));

    const res = await synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic');
    expect(res.insertedTransactions).toBe(1);
    expect(res.attentionMessages).toBe(0);
  });

  it('fails safely on corrupt retry state without overwriting it or advancing checkpoint', async () => {
    const initialCheckpoint = new Date(now - 3 * dayMs).toISOString();
    const corruptRaw = '{not-valid-json';
    await db.run(
      `INSERT INTO app_settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      ['gmail_msg_retry_state:conn-1', corruptRaw],
    );
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    createFakeGmailHarness([[]], new Map());

    await expect(synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic')).rejects.toBeInstanceOf(
      GmailRetryStateCorruptError,
    );
    const stored = await db.get<{ value: string }>('SELECT value FROM app_settings WHERE key = ?', [
      'gmail_msg_retry_state:conn-1',
    ]);
    expect(stored?.value).toBe(corruptRaw);
    const state = await getGmailSyncState();
    expect(state.checkpointAt).toBe(initialCheckpoint);
    expect(state.lastErrorCategory).toBe('state');
    expect(warnSpy).toHaveBeenCalledWith('[gmail-sync] retry_state_corrupt');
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
    const originalRun = db.run.bind(db);
    jest.spyOn(db, 'run').mockImplementation(async (sql, params) => {
      if (
        sql.includes('INSERT INTO app_settings') &&
        params?.[0] === 'gmail_msg_retry_state:conn-1'
      ) {
        throw new Error('Disk full');
      }
      return originalRun(sql, params);
    });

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

  it('discovers a 10-day-old Inbox message via the 30-day recovery scan without moving checkpoint backwards', async () => {
    const recentCheckpoint = new Date(now - 1 * hourMs).toISOString();
    await saveGmailSyncState({
      ...DEFAULT_GMAIL_SYNC_STATE,
      account: { id: 'acct-1', email: 'user@example.com' },
      connectionId: 'conn-1',
      status: 'success',
      checkpointAt: recentCheckpoint,
      lastSuccessfulAt: recentCheckpoint,
    });
    const tenDayOldMsg: FakeMessage = {
      id: 'recovery-10d',
      internalDate: now - 10 * dayMs,
      from: 'HDFC Alerts <alerts@hdfcbank.net>',
      subject: 'Transaction alert',
      body: buildBankTxBody('1200.00', 'Old Recovery Shop', 'REFREC10D'),
    };
    const listedQueries: string[] = [];
    jest.spyOn(GoogleApiClient.prototype, 'requestJson').mockImplementation(async (url: string) => {
      const parsed = new URL(url);
      if (parsed.pathname === '/gmail/v1/users/me/messages') {
        const q = parsed.searchParams.get('q') ?? '';
        listedQueries.push(q);
        const expectedRecoveryAfter = Math.floor((now - GMAIL_RECOVERY_LOOKBACK_MS) / 1000) - 1;
        if (q.startsWith(`after:${expectedRecoveryAfter}`)) {
          return { messages: [{ id: tenDayOldMsg.id }] };
        }
        return { messages: [] };
      }
      const id = decodeURIComponent(parsed.pathname.split('/').pop() ?? '');
      if (parsed.searchParams.get('format') === 'metadata' && id === tenDayOldMsg.id) {
        return {
          id: tenDayOldMsg.id,
          labelIds: ['INBOX'],
          internalDate: String(tenDayOldMsg.internalDate),
          payload: {
            mimeType: 'text/plain',
            headers: [
              { name: 'From', value: tenDayOldMsg.from },
              { name: 'Subject', value: tenDayOldMsg.subject },
            ],
          },
        };
      }
      return {
        id: tenDayOldMsg.id,
        labelIds: ['INBOX'],
        internalDate: String(tenDayOldMsg.internalDate),
        payload: { mimeType: 'text/plain', body: { data: toBase64Url(tenDayOldMsg.body) } },
      };
    });

    const result = await synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic');
    expect(result.recoveryScanRan).toBe(true);
    expect(result.recoveryScanFailed).toBe(false);
    expect(result.recoveryDiscoveredMessages).toBe(1);
    expect(result.insertedTransactions).toBe(1);
    expect(
      listedQueries.some((q) =>
        q.startsWith(`after:${Math.floor((now - GMAIL_RECOVERY_LOOKBACK_MS) / 1000) - 1}`),
      ),
    ).toBe(true);
    expect((await getGmailSyncState()).checkpointAt).toBe(new Date(now).toISOString());

    const lastScan = await db.get<{ value: string }>(
      'SELECT value FROM app_settings WHERE key = ?',
      ['gmail_recovery_last_scan_at:conn-1'],
    );
    expect(lastScan?.value).toBe(new Date(now).toISOString());
  });

  it('does not mark recovery scan complete when recovery listing fails transiently', async () => {
    jest.spyOn(GoogleApiClient.prototype, 'requestJson').mockImplementation(async (url: string) => {
      const parsed = new URL(url);
      if (parsed.pathname === '/gmail/v1/users/me/messages') {
        const q = parsed.searchParams.get('q') ?? '';
        const expectedRecoveryAfter = Math.floor((now - GMAIL_RECOVERY_LOOKBACK_MS) / 1000) - 1;
        if (q.startsWith(`after:${expectedRecoveryAfter}`)) {
          throw new GoogleApiError('server', 'Server busy', 503, true);
        }
        return { messages: [] };
      }
      return {};
    });

    const result = await synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic');
    expect(result.recoveryScanRan).toBe(true);
    expect(result.recoveryScanFailed).toBe(true);
    expect(result.partial).toBe(true);
    const lastScan = await db.get<{ value: string }>(
      'SELECT value FROM app_settings WHERE key = ?',
      ['gmail_recovery_last_scan_at:conn-1'],
    );
    expect(lastScan).toBeUndefined();
  });

  it('skips existing attention entries during automatic 30-day recovery while still processing other discovered messages', async () => {
    const attentionTimestamp = new Date(now - 10 * dayMs).toISOString();
    const attentionEntry = {
      messageId: 'att-skip-1',
      reason: 'unparsed',
      attempts: 3,
      firstSeenAt: attentionTimestamp,
      lastAttemptAt: attentionTimestamp,
      status: 'attention',
      parserVersion: GMAIL_PARSER_VERSION,
    };
    await db.run(
      `INSERT INTO app_settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      ['gmail_msg_retry_state:conn-1', JSON.stringify([attentionEntry])],
    );
    const otherMsg: FakeMessage = {
      id: 'rec-other-1',
      internalDate: now - 10 * dayMs,
      from: 'HDFC Alerts <alerts@hdfcbank.net>',
      subject: 'Transaction alert',
      body: buildBankTxBody('525.00', 'Discovery Cafe', 'REFDISC525'),
    };
    const requestedIds: string[] = [];
    jest.spyOn(GoogleApiClient.prototype, 'requestJson').mockImplementation(async (url: string) => {
      const parsed = new URL(url);
      if (parsed.pathname === '/gmail/v1/users/me/messages') {
        const q = parsed.searchParams.get('q') ?? '';
        const expectedRecoveryAfter = Math.floor((now - GMAIL_RECOVERY_LOOKBACK_MS) / 1000) - 1;
        if (q.startsWith(`after:${expectedRecoveryAfter}`)) {
          return { messages: [{ id: attentionEntry.messageId }, { id: otherMsg.id }] };
        }
        return { messages: [] };
      }
      const id = decodeURIComponent(parsed.pathname.split('/').pop() ?? '');
      requestedIds.push(id);
      if (parsed.searchParams.get('format') === 'metadata' && id === otherMsg.id) {
        return {
          id: otherMsg.id,
          labelIds: ['INBOX'],
          internalDate: String(otherMsg.internalDate),
          payload: {
            mimeType: 'text/plain',
            headers: [
              { name: 'From', value: otherMsg.from },
              { name: 'Subject', value: otherMsg.subject },
            ],
          },
        };
      }
      return {
        id: otherMsg.id,
        labelIds: ['INBOX'],
        internalDate: String(otherMsg.internalDate),
        payload: { mimeType: 'text/plain', body: { data: toBase64Url(otherMsg.body) } },
      };
    });

    const result = await synchronizeGmailTransactions(db, TEST_CONFIG, 'automatic');
    expect(requestedIds).not.toContain(attentionEntry.messageId);
    expect(requestedIds).toContain(otherMsg.id);
    expect(result.recoveryScanRan).toBe(true);
    expect(result.recoveryScanFailed).toBe(false);
    expect(result.recoveryDiscoveredMessages).toBe(1);
    expect(result.insertedTransactions).toBe(1);
    expect(result.attentionMessages).toBe(1);
    expect(result.partial).toBe(false);
    expect((await getGmailSyncState()).checkpointAt).toBe(new Date(now).toISOString());

    const storedRetry = await db.get<{ value: string }>(
      'SELECT value FROM app_settings WHERE key = ?',
      ['gmail_msg_retry_state:conn-1'],
    );
    expect(JSON.parse(storedRetry?.value ?? '[]')).toEqual([attentionEntry]);
    const lastScan = await db.get<{ value: string }>(
      'SELECT value FROM app_settings WHERE key = ?',
      ['gmail_recovery_last_scan_at:conn-1'],
    );
    expect(lastScan?.value).toBe(new Date(now).toISOString());
  });
});
