import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  isGmailSyncDue,
  reconcileGmailSyncState,
} from '../src/services/gmail/gmailSyncCoordinator';
import {
  DEFAULT_GMAIL_SYNC_STATE,
  getGmailSyncState,
  saveGmailSyncState,
} from '../src/services/gmail/gmailSyncState';
import { clearMockSecureStore } from './mocks/expoSecureStore';

const mockGetGmailSyncWorkStatus = jest.fn<() => Promise<unknown>>();

jest.mock('../src/services/gmail/gmailWorkManager', () => ({
  getGmailSyncWorkStatus: () => mockGetGmailSyncWorkStatus(),
}));

describe('reconcileGmailSyncState race and SUCCEEDED recovery', () => {
  beforeEach(async () => {
    clearMockSecureStore();
    jest.clearAllMocks();
    await saveGmailSyncState({
      ...DEFAULT_GMAIL_SYNC_STATE,
      account: { id: 'acct-1', email: 'user@example.com' },
      connectionId: 'conn-1',
      status: 'queued',
      workRequestId: 'req-1',
      lastMode: 'manual',
    });
  });

  it('does not overwrite a newer completed result written while getGmailSyncWorkStatus is in flight', async () => {
    mockGetGmailSyncWorkStatus.mockImplementation(async () => {
      // Simulate worker finishing and persisting terminal result mid-reconciliation.
      await saveGmailSyncState({
        ...DEFAULT_GMAIL_SYNC_STATE,
        account: { id: 'acct-1', email: 'user@example.com' },
        connectionId: 'conn-1',
        status: 'completed',
        workRequestId: 'req-1',
        lastMode: 'manual',
        lastResult: {
          workRequestId: 'req-1',
          mode: 'manual',
          status: 'completed',
          discoveredMessages: 2,
          checkedMessages: 2,
          nonBankSendersSkipped: 0,
          filterRejectedMessages: 0,
          attachmentsSkipped: 0,
          parserSkippedMessages: 0,
          parsedTransactions: 2,
          insertedTransactions: 1,
          duplicateTransactions: 1,
          failedMessages: 0,
          retryPendingMessages: 0,
          attentionMessages: 0,
          partial: false,
          completedAt: '2026-12-31T16:00:00.000Z',
        },
      });
      return {
        exists: true,
        workRequestId: 'req-1',
        state: 'ENQUEUED',
        runAttemptCount: 0,
        mode: 'manual',
      };
    });

    const reconciled = await reconcileGmailSyncState();
    expect(reconciled.status).toBe('completed');
    expect(reconciled.lastResult?.workRequestId).toBe('req-1');
    expect((await getGmailSyncState()).status).toBe('completed');
  });

  it('recovers SUCCEEDED as completed when lastResult matches workRequestId (preserving partial)', async () => {
    await saveGmailSyncState({
      ...DEFAULT_GMAIL_SYNC_STATE,
      account: { id: 'acct-1', email: 'user@example.com' },
      connectionId: 'conn-1',
      status: 'running',
      workRequestId: 'req-2',
      lastMode: 'manual',
      lastResult: {
        workRequestId: 'req-2',
        mode: 'manual',
        status: 'partial',
        discoveredMessages: 3,
        checkedMessages: 3,
        nonBankSendersSkipped: 0,
        filterRejectedMessages: 0,
        attachmentsSkipped: 0,
        parserSkippedMessages: 0,
        parsedTransactions: 2,
        insertedTransactions: 2,
        duplicateTransactions: 0,
        failedMessages: 1,
        retryPendingMessages: 0,
        attentionMessages: 0,
        partial: true,
        completedAt: '2026-12-31T16:05:00.000Z',
      },
    });
    mockGetGmailSyncWorkStatus.mockResolvedValue({
      exists: false,
      workRequestId: 'req-2',
      state: 'SUCCEEDED',
      runAttemptCount: 0,
      mode: 'manual',
    });

    const reconciled = await reconcileGmailSyncState();
    expect(reconciled.status).toBe('completed');
    expect(reconciled.lastResult?.partial).toBe(true);
    expect(reconciled.lastErrorCategory).toBeNull();
  });

  it('falls back conservatively to failed when SUCCEEDED has no matching lastResult', async () => {
    mockGetGmailSyncWorkStatus.mockResolvedValue({
      exists: false,
      workRequestId: 'req-1',
      state: 'SUCCEEDED',
      runAttemptCount: 0,
      mode: 'manual',
    });

    const reconciled = await reconcileGmailSyncState();
    expect(reconciled.status).toBe('failed');
    expect(reconciled.lastErrorCategory).toBe('api');
  });

  it('does not apply an older WorkManager terminal status to a newer attempt', async () => {
    await saveGmailSyncState({
      ...DEFAULT_GMAIL_SYNC_STATE,
      account: { id: 'acct-1', email: 'user@example.com' },
      connectionId: 'conn-1',
      status: 'running',
      workRequestId: 'req-newer',
      lastMode: 'manual',
      lastAttemptAt: '2026-12-31T10:00:00.000Z',
    });
    mockGetGmailSyncWorkStatus.mockResolvedValue({
      exists: false,
      workRequestId: 'req-older',
      state: 'FAILED',
      runAttemptCount: 1,
      mode: 'automatic',
    });

    const reconciled = await reconcileGmailSyncState();
    expect(reconciled.status).toBe('running');
    expect(reconciled.workRequestId).toBe('req-newer');
    expect(reconciled.lastAttemptAt).toBe('2026-12-31T10:00:00.000Z');
  });

  describe('terminal failure/cancellation lastAttemptAt cooldown', () => {
    const fixedNow = Date.parse('2026-12-31T16:00:00.000Z');
    const fixedNowIso = new Date(fixedNow).toISOString();

    beforeEach(() => {
      jest.useFakeTimers();
      jest.setSystemTime(fixedNow);
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('records lastAttemptAt when null on terminal failure and blocks immediate automatic re-queue', async () => {
      await saveGmailSyncState({
        ...DEFAULT_GMAIL_SYNC_STATE,
        account: { id: 'acct-1', email: 'user@example.com' },
        connectionId: 'conn-1',
        status: 'queued',
        workRequestId: 'req-1',
        lastMode: 'manual',
        lastAttemptAt: null,
        syncIntervalHours: 4,
      });
      mockGetGmailSyncWorkStatus.mockResolvedValue({
        exists: false,
        workRequestId: 'req-1',
        state: 'FAILED',
        runAttemptCount: 4,
        mode: 'manual',
      });

      const reconciled = await reconcileGmailSyncState();
      expect(reconciled.status).toBe('failed');
      expect(reconciled.lastAttemptAt).toBe(fixedNowIso);
      expect(isGmailSyncDue(reconciled, fixedNow)).toBe(false);
      // Due again once the configured 4-hour interval expires
      expect(isGmailSyncDue(reconciled, fixedNow + 4 * 60 * 60_000)).toBe(true);
    });

    it('refreshes an older lastAttemptAt on terminal failure', async () => {
      await saveGmailSyncState({
        ...DEFAULT_GMAIL_SYNC_STATE,
        account: { id: 'acct-1', email: 'user@example.com' },
        connectionId: 'conn-1',
        status: 'queued',
        workRequestId: 'req-1',
        lastMode: 'manual',
        lastAttemptAt: '2026-12-31T08:00:00.000Z',
        syncIntervalHours: 4,
      });
      mockGetGmailSyncWorkStatus.mockResolvedValue({
        exists: false,
        workRequestId: 'req-1',
        state: 'FAILED',
        runAttemptCount: 4,
        mode: 'manual',
      });

      const reconciled = await reconcileGmailSyncState();
      expect(reconciled.lastAttemptAt).toBe(fixedNowIso);
      expect(isGmailSyncDue(reconciled, fixedNow)).toBe(false);
    });

    it('preserves a newer valid lastAttemptAt on terminal failure', async () => {
      const newerIso = '2026-12-31T17:00:00.000Z';
      await saveGmailSyncState({
        ...DEFAULT_GMAIL_SYNC_STATE,
        account: { id: 'acct-1', email: 'user@example.com' },
        connectionId: 'conn-1',
        status: 'queued',
        workRequestId: 'req-1',
        lastMode: 'manual',
        lastAttemptAt: newerIso,
      });
      mockGetGmailSyncWorkStatus.mockResolvedValue({
        exists: false,
        workRequestId: 'req-1',
        state: 'FAILED',
        runAttemptCount: 4,
        mode: 'manual',
      });

      const reconciled = await reconcileGmailSyncState();
      expect(reconciled.lastAttemptAt).toBe(newerIso);
    });

    it('applies the same cooldown timestamp on terminal cancellation', async () => {
      await saveGmailSyncState({
        ...DEFAULT_GMAIL_SYNC_STATE,
        account: { id: 'acct-1', email: 'user@example.com' },
        connectionId: 'conn-1',
        status: 'queued',
        workRequestId: 'req-1',
        lastMode: 'manual',
        lastAttemptAt: null,
        syncIntervalHours: 4,
      });
      mockGetGmailSyncWorkStatus.mockResolvedValue({
        exists: false,
        workRequestId: 'req-1',
        state: 'CANCELLED',
        runAttemptCount: 0,
        mode: 'manual',
      });

      const reconciled = await reconcileGmailSyncState();
      expect(reconciled.status).toBe('cancelled');
      expect(reconciled.lastAttemptAt).toBe(fixedNowIso);
      expect(isGmailSyncDue(reconciled, fixedNow)).toBe(false);
    });

    it('does not update lastAttemptAt while WorkManager reports ENQUEUED or RUNNING', async () => {
      await saveGmailSyncState({
        ...DEFAULT_GMAIL_SYNC_STATE,
        account: { id: 'acct-1', email: 'user@example.com' },
        connectionId: 'conn-1',
        status: 'queued',
        workRequestId: 'req-1',
        lastMode: 'manual',
        lastAttemptAt: null,
      });
      mockGetGmailSyncWorkStatus.mockResolvedValue({
        exists: true,
        workRequestId: 'req-1',
        state: 'ENQUEUED',
        runAttemptCount: 0,
        mode: 'manual',
      });
      expect((await reconcileGmailSyncState()).lastAttemptAt).toBeNull();

      mockGetGmailSyncWorkStatus.mockResolvedValue({
        exists: true,
        workRequestId: 'req-1',
        state: 'RUNNING',
        runAttemptCount: 0,
        mode: 'manual',
      });
      expect((await reconcileGmailSyncState()).lastAttemptAt).toBeNull();
    });
  });

  describe('cycle-anchored isGmailSyncDue (lastCycleCompletedAt)', () => {
    const baseState = {
      ...DEFAULT_GMAIL_SYNC_STATE,
      account: { id: 'acct-1', email: 'user@example.com' },
      connectionId: 'conn-1',
      status: 'completed' as const,
      syncIntervalHours: 6,
    };

    it('evaluates interval strictly from lastCycleCompletedAt, not checkpointAt/lastSuccessfulAt', () => {
      const completedAt = Date.parse('2026-12-31T10:00:00.000Z');
      const state = {
        ...baseState,
        // Old checkpoint / lastSuccessfulAt from 12 hours ago (e.g. after earlier failed cycle)
        checkpointAt: '2026-12-30T22:00:00.000Z',
        lastSuccessfulAt: '2026-12-30T22:00:00.000Z',
        lastCycleCompletedAt: new Date(completedAt).toISOString(),
      };

      // 1 ms before 6h elapsed -> not due
      expect(isGmailSyncDue(state, completedAt + 6 * 60 * 60_000 - 1)).toBe(false);
      // Exactly 6h elapsed -> due
      expect(isGmailSyncDue(state, completedAt + 6 * 60 * 60_000)).toBe(true);
    });

    it('does not retry a failed cycle on app open before the next interval elapses', () => {
      const failedAt = Date.parse('2026-12-31T10:00:00.000Z');
      const state = {
        ...baseState,
        status: 'failed' as const,
        lastCycleCompletedAt: new Date(failedAt).toISOString(),
        lastCycleOutcome: 'failed' as const,
        lastSuccessfulAt: '2026-12-30T00:00:00.000Z',
      };

      expect(isGmailSyncDue(state, failedAt + 3 * 60 * 60_000)).toBe(false);
      expect(isGmailSyncDue(state, failedAt + 6 * 60 * 60_000)).toBe(true);
    });

    it('returns false when detection is disabled, reconnect is required, or sync is active', () => {
      const dueTime = Date.parse('2026-12-31T20:00:00.000Z');
      const overdue = {
        ...baseState,
        lastCycleCompletedAt: '2026-12-31T08:00:00.000Z',
      };

      expect(isGmailSyncDue({ ...overdue, detectionEnabled: false }, dueTime)).toBe(false);
      expect(isGmailSyncDue({ ...overdue, status: 'reconnect_required' }, dueTime)).toBe(false);
      expect(isGmailSyncDue({ ...overdue, status: 'running' }, dueTime)).toBe(false);
      expect(isGmailSyncDue({ ...overdue, status: 'queued' }, dueTime)).toBe(false);
    });
  });
});
