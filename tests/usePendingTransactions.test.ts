import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { createHookHarness } from './setup/hookTestRunner';
import type { PendingTransaction } from '../src/shared/types/domain';

const mockGetDatabase = jest.fn(async () => ({ id: 'mock-db' }));
const mockLoadPending = jest.fn<() => Promise<PendingTransaction[]>>();
const listeners = new Map<string, Set<() => void>>();

const mockNotifyDataChanged = (scope: string) => {
  const toNotify = new Set<() => void>();
  for (const [registeredScope, set] of listeners.entries()) {
    if (registeredScope === scope || registeredScope === 'all') {
      for (const fn of set) toNotify.add(fn);
    }
  }
  for (const fn of toNotify) fn();
};

jest.doMock('../src/core/database/connection/expoClient', () => ({
  getDatabase: () => mockGetDatabase(),
}));

jest.doMock('../src/core/data/financeLoaders', () => ({
  loadPendingTransactionsShared: () => mockLoadPending(),
}));

jest.doMock('../src/core/database/initialization/notify', () => ({
  onDataChanged: (listener: () => void, scopes: string[] = ['all']) => {
    for (const s of scopes) {
      if (!listeners.has(s)) listeners.set(s, new Set());
      listeners.get(s)!.add(listener);
    }
    return () => {
      for (const s of scopes) listeners.get(s)?.delete(listener);
    };
  },
}));

let usePendingTransactions: typeof import('../src/features/pending-transactions/hooks/usePendingTransactions').usePendingTransactions;

beforeAll(async () => {
  ({ usePendingTransactions } =
    await import('../src/features/pending-transactions/hooks/usePendingTransactions'));
});

function makePending(id: string): PendingTransaction {
  return {
    id,
    source: 'sms',
    fingerprint: `fp-${id}`,
    type: 'expense',
    amountPaise: 5000,
    localDate: '2026-12-30',
    localTime: '10:00',
    merchant: 'Cafe',
    paymentMethod: 'upi',
    categoryId: null,
    accountId: null,
    counterpartyAccountId: null,
    linkedTransactionId: null,
    referenceId: null,
    maskedAccount: null,
    institutionCode: null,
    confidence: 80,
    status: 'pending',
    createdAt: '2026-12-30T10:00:00.000Z',
    updatedAt: '2026-12-30T10:00:00.000Z',
  } as PendingTransaction;
}

const flushMicrotasks = async () => {
  for (let i = 0; i < 5; i += 1) {
    await Promise.resolve();
  }
};

describe('usePendingTransactions hook', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    listeners.clear();
  });

  it('does not fetch while disabled and loads pending items once enabled', async () => {
    mockLoadPending.mockResolvedValue([makePending('p-1')]);

    const harness = createHookHarness(
      (props: { enabled: boolean }) => usePendingTransactions(props.enabled),
      { enabled: false },
    );
    expect(mockLoadPending).not.toHaveBeenCalled();
    expect(harness.current.pendingTransactions).toEqual([]);

    harness.rerender({ enabled: true });
    await flushMicrotasks();
    harness.rerender({ enabled: true });

    expect(mockLoadPending).toHaveBeenCalledTimes(1);
    expect(harness.current.pendingTransactions.map((p) => p.id)).toEqual(['p-1']);
    expect(harness.current.loading).toBe(false);

    harness.unmount();
  });

  it('refreshes on pending/sms change events, clears state, and unsubscribes on unmount', async () => {
    mockLoadPending.mockResolvedValueOnce([makePending('p-1')]);
    const harness = createHookHarness(
      (props: { enabled: boolean }) => usePendingTransactions(props.enabled),
      { enabled: true },
    );
    await flushMicrotasks();
    harness.rerender({ enabled: true });
    expect(harness.current.pendingTransactions).toHaveLength(1);

    mockLoadPending.mockResolvedValueOnce([makePending('p-1'), makePending('p-2')]);
    mockNotifyDataChanged('pending');
    await flushMicrotasks();
    harness.rerender({ enabled: true });
    expect(harness.current.pendingTransactions).toHaveLength(2);

    harness.current.clearData();
    harness.rerender({ enabled: false });
    expect(harness.current.pendingTransactions).toEqual([]);

    harness.unmount();
    const callsBefore = mockLoadPending.mock.calls.length;
    mockNotifyDataChanged('sms');
    await flushMicrotasks();
    expect(mockLoadPending.mock.calls.length).toBe(callsBefore);
    expect(harness.updatesAfterUnmount).toBe(0);
  });
});
