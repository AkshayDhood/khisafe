import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import type { DbClient } from '../src/core/database/connection/adapter';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import * as expoClient from '../src/core/database/connection/expoClient';
import * as financeLoaders from '../src/core/data/financeLoaders';
import { notifyDataChanged } from '../src/core/database/initialization/notify';
import {
  createFixedDeposit,
  updateFixedDeposit,
} from '../src/core/database/repositories/fixedDeposits';
import * as fdRepo from '../src/core/database/repositories/fixedDeposits';
import {
  acceptRecurringDepositPending,
  createRecurringDeposit,
  generateDueRecurringDepositPending,
  setRecurringDepositPaused,
  skipRecurringDepositPending,
  updateRecurringDeposit,
  updateRecurringDepositPending,
} from '../src/core/database/repositories/recurringDeposits';
import * as rdRepo from '../src/core/database/repositories/recurringDeposits';
import * as mfRepo from '../src/core/database/repositories/mutualFunds';
import * as dateUtils from '../src/shared/utils/dates';
import {
  addMutualFundInvestment,
  createMutualFund,
  deleteMutualFundTransaction,
  generateDueMutualFundPending,
  updateMutualFund,
  updateMutualFundPending,
} from '../src/core/database/repositories/mutualFunds';
import { useHomeData } from '../src/features/home/hooks/useHomeData';
import { useInvestmentsData } from '../src/features/investments/hooks/useInvestmentsData';
import { AppState, type AppStateStatus } from 'react-native';
import { summarizeFixedDeposits } from '../src/features/investments/services/fixedDeposits';
import {
  combineInvestmentSummaries,
  summarizeRecurringDeposits,
} from '../src/features/investments/services/recurringDeposits';
import { summarizeMutualFunds } from '../src/features/investments/services/mutualFunds';
import { createHookHarness } from './setup/hookTestRunner';
import { toLocalDateString } from '../src/shared/utils/dates';

jest.mock('react-native', () => {
  const actualRN = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ...actualRN,
    AppState: {
      ...actualRN.AppState,
      addEventListener: jest.fn(() => ({ remove: jest.fn() })),
    },
  };
});

describe('Investments Module Loading and Empty State Verification', () => {
  let db: DbClient;

  beforeEach(async () => {
    jest.mocked(AppState.addEventListener).mockImplementation(() => ({ remove: jest.fn() }));
    db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);

    jest.spyOn(expoClient, 'getDatabase').mockResolvedValue(db);
  });

  describe('Empty database investment loading', () => {
    it('completes loading with zero records and returns non-null data containing empty arrays', async () => {
      const harness = createHookHarness(useInvestmentsData, true as boolean);

      // Initially loading
      expect(harness.current.loading).toBe(true);

      // Allow async fetch to complete
      await harness.current.refresh();
      harness.rerender();

      expect(harness.current.loading).toBe(false);
      expect(harness.current.error).toBeNull();
      expect(harness.current.data).not.toBeNull();

      const data = harness.current.data!;
      expect(data.fixedDeposits).toEqual([]);
      expect(data.recurringDeposits).toEqual([]);
      expect(data.rdTransactions).toEqual([]);
      expect(data.rdPending).toEqual([]);
      expect(data.mutualFunds).toEqual([]);
      expect(data.mfTransactions).toEqual([]);
      expect(data.mfSchedules).toEqual([]);
      expect(data.mfPending).toEqual([]);
      expect(data.mfValuations).toEqual([]);
      expect(data.investmentModules).toEqual([]);
      expect(data.investmentActivities).toEqual([]);

      harness.unmount();
    });

    it('refreshes only date-dependent pending investment lists when resumed on a new date', async () => {
      let onAppStateChange: ((state: AppStateStatus) => void) | undefined;
      const appStateMock = jest.mocked(AppState.addEventListener);
      appStateMock.mockImplementation((_event, listener) => {
        onAppStateChange = listener as (state: AppStateStatus) => void;
        return { remove: jest.fn() };
      });
      const dateSpy = jest.spyOn(dateUtils, 'toLocalDateString').mockReturnValue('2026-11-27');
      const fullLoadSpy = jest.spyOn(financeLoaders, 'loadInvestmentsDataFromDb');
      const pendingLoadSpy = jest.spyOn(financeLoaders, 'loadInvestmentPendingDataFromDb');
      const pendingRdSpy = jest.spyOn(rdRepo, 'listRecurringDepositPending');
      const pendingMfSpy = jest.spyOn(mfRepo, 'listMutualFundPendingEntries');
      const fixedDepositsSpy = jest.spyOn(fdRepo, 'listFixedDeposits');
      const recurringDepositsSpy = jest.spyOn(rdRepo, 'listRecurringDeposits');
      const mutualFundsSpy = jest.spyOn(mfRepo, 'listMutualFunds');
      const harness = createHookHarness(useInvestmentsData, true as boolean);
      try {
        await harness.current.refresh();
        harness.rerender();
        fullLoadSpy.mockClear();
        pendingLoadSpy.mockClear();
        pendingRdSpy.mockClear();
        pendingMfSpy.mockClear();
        fixedDepositsSpy.mockClear();
        recurringDepositsSpy.mockClear();
        mutualFundsSpy.mockClear();

        dateSpy.mockReturnValue('2026-11-28');
        onAppStateChange?.('active');
        await new Promise((resolve) => setTimeout(resolve, 20));
        harness.rerender();

        expect(fullLoadSpy).not.toHaveBeenCalled();
        expect(pendingLoadSpy).toHaveBeenCalledTimes(1);
        expect(pendingRdSpy).toHaveBeenCalledTimes(1);
        expect(pendingMfSpy).toHaveBeenCalledTimes(1);
        expect(fixedDepositsSpy).not.toHaveBeenCalled();
        expect(recurringDepositsSpy).not.toHaveBeenCalled();
        expect(mutualFundsSpy).not.toHaveBeenCalled();
        expect(harness.current.data?.currentDate).toBe('2026-11-28');
      } finally {
        harness.unmount();
        mutualFundsSpy.mockRestore();
        recurringDepositsSpy.mockRestore();
        fixedDepositsSpy.mockRestore();
        pendingMfSpy.mockRestore();
        pendingRdSpy.mockRestore();
        pendingLoadSpy.mockRestore();
        fullLoadSpy.mockRestore();
        dateSpy.mockRestore();
        appStateMock.mockImplementation(() => ({ remove: jest.fn() }));
      }
    });

    it('ensures waitingForInvestments evaluates to false when data arrives for empty DB', async () => {
      const harness = createHookHarness(useInvestmentsData, true as boolean);

      const tab = 'investments';
      const showRdPending = false;
      const showInvestmentActivity = false;

      // Before data arrives
      const waitingBefore =
        (tab === 'investments' || showRdPending || showInvestmentActivity) &&
        harness.current.loading &&
        harness.current.data === null;
      expect(waitingBefore).toBe(true);

      // Await fetch
      await harness.current.refresh();
      harness.rerender();

      // After data arrives (even with empty database, data is non-null)
      const waitingAfter =
        (tab === 'investments' || showRdPending || showInvestmentActivity) &&
        harness.current.loading &&
        harness.current.data === null;
      expect(waitingAfter).toBe(false);

      harness.unmount();
    });
  });

  describe('Empty state summaries for investment sub-types', () => {
    const today = toLocalDateString();

    it('handles zero Fixed Deposits cleanly without error', () => {
      const fdSummary = summarizeFixedDeposits([], today);
      expect(fdSummary.totalValuePaise).toBe(0);
      expect(fdSummary.principalPaise).toBe(0);
      expect(fdSummary.accumulatedInterestPaise).toBe(0);
      expect(fdSummary.activeCount).toBe(0);
      expect(fdSummary.maturedCount).toBe(0);
    });

    it('handles zero Recurring Deposits cleanly without error', () => {
      const rdSummary = summarizeRecurringDeposits([], [], today);
      expect(rdSummary.portfolioValuePaise).toBe(0);
      expect(rdSummary.investedPaise).toBe(0);
      expect(rdSummary.interestPaise).toBe(0);
      expect(rdSummary.activeCount).toBe(0);
    });

    it('handles zero Mutual Funds cleanly without error', () => {
      const mfSummary = summarizeMutualFunds([], [], [], []);
      expect(mfSummary.totalCurrentValuePaise).toBe(0);
      expect(mfSummary.totalInvestedPaise).toBe(0);
      expect(mfSummary.absoluteReturnsPaise).toBe(0);
      expect(mfSummary.activeFundCount).toBe(0);
    });

    it('combines empty investment summaries into a zero total portfolio', () => {
      const fd = summarizeFixedDeposits([], today);
      const rd = summarizeRecurringDeposits([], [], today);
      const mf = summarizeMutualFunds([], [], [], []);

      const combined = combineInvestmentSummaries(
        {
          portfolioValuePaise: fd.totalValuePaise,
          investedPaise: fd.principalPaise,
          interestPaise: fd.accumulatedInterestPaise,
          activeCount: fd.activeCount,
        },
        rd,
        {
          portfolioValuePaise: mf.totalCurrentValuePaise,
          investedPaise: mf.totalInvestedPaise,
          interestPaise: mf.absoluteReturnsPaise,
          activeCount: mf.activeFundCount,
        },
      );

      expect(combined.portfolioValuePaise).toBe(0);
      expect(combined.investedPaise).toBe(0);
      expect(combined.interestPaise).toBe(0);
      expect(combined.activeCount).toBe(0);
    });
  });

  describe('Investment data fetching when investments exist', () => {
    it('correctly loads and populates records when investments are present', async () => {
      await createFixedDeposit(db, {
        bankName: 'HDFC Bank',
        principalPaise: 5000000, // ₹50,000
        interestRate: 7.5,
        startDate: '2026-01-01',
        tenure: { years: 1, months: 0, days: 0 },
        maturityDate: '2027-01-01',
        payoutType: 'cumulative',
        compoundingFrequency: 'quarterly',
      });

      const harness = createHookHarness(useInvestmentsData, true as boolean);
      await harness.current.refresh();
      harness.rerender();

      expect(harness.current.loading).toBe(false);
      expect(harness.current.error).toBeNull();
      expect(harness.current.data).not.toBeNull();

      const fds = harness.current.data!.fixedDeposits;
      expect(fds.length).toBe(1);
      expect(fds[0].bankName).toBe('HDFC Bank');
      expect(fds[0].principalPaise).toBe(5000000);

      harness.unmount();
    });
  });

  describe('Error handling during investment data fetching', () => {
    it('sets error state, stops loading, and allows retry without being stuck', async () => {
      jest
        .spyOn(expoClient, 'getDatabase')
        .mockRejectedValue(new Error('Simulated database failure'));

      const harness = createHookHarness(useInvestmentsData, true as boolean);
      await harness.current.refresh();
      harness.rerender();

      expect(harness.current.loading).toBe(false);
      expect(harness.current.error).toBe('Simulated database failure');
      expect(harness.current.data).toBeNull();

      // Now retry with working database
      jest.spyOn(expoClient, 'getDatabase').mockResolvedValue(db);
      await harness.current.refresh();
      harness.rerender();

      expect(harness.current.loading).toBe(false);
      expect(harness.current.error).toBeNull();
      expect(harness.current.data).not.toBeNull();

      harness.unmount();
    });
  });

  describe('Single-Flight Coalescing and refreshIfStale', () => {
    it('triggers only one loadInvestmentsDataFromDb call on FD create/edit + refreshIfStale', async () => {
      const loadSpy = jest.spyOn(financeLoaders, 'loadInvestmentsDataFromDb');
      const harness = createHookHarness(useInvestmentsData, true as boolean);
      try {
        await harness.current.refresh();
        harness.rerender();

        loadSpy.mockClear();
        const fd = await createFixedDeposit(db, {
          bankName: 'ICICI Bank',
          principalPaise: 2500000,
          interestRate: 7.2,
          startDate: '2026-06-01',
          tenure: { years: 1, months: 0, days: 0 },
          maturityDate: '2027-06-01',
          payoutType: 'cumulative',
          compoundingFrequency: 'quarterly',
        });
        await harness.current.refreshIfStale();
        harness.rerender();

        expect(loadSpy).toHaveBeenCalledTimes(1);
        expect(harness.current.data!.fixedDeposits).toHaveLength(1);

        loadSpy.mockClear();
        await updateFixedDeposit(db, fd.id, {
          bankName: 'ICICI Bank Updated',
          principalPaise: 3000000,
          interestRate: 7.4,
          startDate: '2026-06-01',
          tenure: { years: 1, months: 0, days: 0 },
          maturityDate: '2027-06-01',
          payoutType: 'cumulative',
          compoundingFrequency: 'quarterly',
        });
        await harness.current.refreshIfStale();
        harness.rerender();

        expect(loadSpy).toHaveBeenCalledTimes(1);
        expect(harness.current.data!.fixedDeposits[0].principalPaise).toBe(3000000);
      } finally {
        loadSpy.mockRestore();
        harness.unmount();
      }
    });

    it('coalesces concurrent refreshes and runs a trailing refresh when notified mid-flight', async () => {
      const harness = createHookHarness(useInvestmentsData, true as boolean);
      await harness.current.refresh();
      harness.rerender();

      const initialResult = await financeLoaders.loadInvestmentsDataFromDb();
      let resolveFirst!: (
        val: Awaited<ReturnType<typeof financeLoaders.loadInvestmentsDataFromDb>>,
      ) => void;
      const loadSpy = jest
        .spyOn(financeLoaders, 'loadInvestmentsDataFromDb')
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveFirst = resolve;
            }),
        );

      try {
        const firstRefresh = harness.current.refresh();
        const secondRefresh = harness.current.refresh();
        const fdPromise = createFixedDeposit(db, {
          bankName: 'SBI',
          principalPaise: 1000000,
          interestRate: 6.8,
          startDate: '2026-02-01',
          tenure: { years: 1, months: 0, days: 0 },
          maturityDate: '2027-02-01',
          payoutType: 'cumulative',
          compoundingFrequency: 'quarterly',
        });

        await new Promise((r) => setTimeout(r, 20));
        resolveFirst(initialResult);
        await Promise.all([firstRefresh, secondRefresh, fdPromise]);
        harness.rerender();

        expect(loadSpy).toHaveBeenCalledTimes(2);
        expect(harness.current.data!.fixedDeposits).toHaveLength(1);
        expect(harness.current.data!.fixedDeposits[0].bankName).toBe('SBI');
      } finally {
        loadSpy.mockRestore();
        harness.unmount();
      }
    });

    it('shares in-flight promise for duplicate refresh requests without triggering a second reload', async () => {
      const harness = createHookHarness(useInvestmentsData, true as boolean);
      await harness.current.refresh();
      harness.rerender();

      const initialResult = await financeLoaders.loadInvestmentsDataFromDb();
      let resolveFirst!: (
        val: Awaited<ReturnType<typeof financeLoaders.loadInvestmentsDataFromDb>>,
      ) => void;
      const loadSpy = jest.spyOn(financeLoaders, 'loadInvestmentsDataFromDb').mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      );

      try {
        const firstRefresh = harness.current.refresh();
        const duplicateRefresh = harness.current.refresh();
        const staleCheck = harness.current.refreshIfStale();

        await new Promise((r) => setTimeout(r, 10));
        expect(loadSpy).toHaveBeenCalledTimes(1);

        resolveFirst(initialResult);
        await Promise.all([firstRefresh, duplicateRefresh, staleCheck]);

        expect(loadSpy).toHaveBeenCalledTimes(1);
      } finally {
        loadSpy.mockRestore();
        harness.unmount();
      }
    });

    it('coalesces multiple mid-flight notifications into one trailing refresh and never loses a notification during trailing run', async () => {
      const harness = createHookHarness(useInvestmentsData, true as boolean);
      await harness.current.refresh();
      harness.rerender();

      const initialResult = await financeLoaders.loadInvestmentsDataFromDb();
      let resolveFirst!: (
        val: Awaited<ReturnType<typeof financeLoaders.loadInvestmentsDataFromDb>>,
      ) => void;
      let resolveSecond!: (
        val: Awaited<ReturnType<typeof financeLoaders.loadInvestmentsDataFromDb>>,
      ) => void;

      const loadSpy = jest
        .spyOn(financeLoaders, 'loadInvestmentsDataFromDb')
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveFirst = resolve;
            }),
        )
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveSecond = resolve;
            }),
        );

      try {
        const firstRefresh = harness.current.refresh();
        await new Promise((r) => setTimeout(r, 10));

        const n1 = notifyDataChanged('investments');
        const n2 = notifyDataChanged('investments');
        await new Promise((r) => setTimeout(r, 10));

        let firstResolved = false;
        void firstRefresh.then(() => {
          firstResolved = true;
        });

        resolveFirst(initialResult);
        await new Promise((r) => setTimeout(r, 10));
        expect(loadSpy).toHaveBeenCalledTimes(2);
        expect(firstResolved).toBe(false);

        const fdPromise = createFixedDeposit(db, {
          bankName: 'Trailing FD',
          principalPaise: 500000,
          interestRate: 7.0,
          startDate: '2026-03-01',
          tenure: { years: 1, months: 0, days: 0 },
          maturityDate: '2027-03-01',
          payoutType: 'cumulative',
          compoundingFrequency: 'quarterly',
        });
        await new Promise((r) => setTimeout(r, 10));
        resolveSecond(initialResult);

        await Promise.all([firstRefresh, n1, n2, fdPromise]);
        harness.rerender();

        expect(loadSpy).toHaveBeenCalledTimes(3);
        expect(harness.current.data!.fixedDeposits).toHaveLength(1);
        expect(harness.current.data!.fixedDeposits[0].bankName).toBe('Trailing FD');
      } finally {
        loadSpy.mockRestore();
        harness.unmount();
      }
    });

    it('triggers only one loadInvestmentsDataFromDb call for RD create, edit, and pending accept/edit/skip', async () => {
      const loadSpy = jest.spyOn(financeLoaders, 'loadInvestmentsDataFromDb');
      const harness = createHookHarness(useInvestmentsData, true as boolean);
      try {
        await harness.current.refresh();
        harness.rerender();

        loadSpy.mockClear();
        const rd = await createRecurringDeposit(db, {
          bankName: 'Axis RD',
          instalmentPaise: 500000,
          instalmentFrequency: 'monthly',
          interestRate: 7.0,
          startDate: '2026-01-01',
          tenure: { years: 2, months: 0, days: 0 },
          maturityDate: '2028-01-01',
          compoundingFrequency: 'quarterly',
          notificationsEnabled: true,
        });
        await harness.current.refreshIfStale();
        harness.rerender();
        expect(loadSpy).toHaveBeenCalledTimes(1);
        expect(harness.current.data!.recurringDeposits).toHaveLength(1);

        loadSpy.mockClear();
        await updateRecurringDeposit(db, rd.id, {
          bankName: 'Axis RD Updated',
          instalmentPaise: 600000,
          instalmentFrequency: 'monthly',
          interestRate: 7.2,
          startDate: '2026-01-01',
          tenure: { years: 2, months: 0, days: 0 },
          maturityDate: '2028-01-01',
          compoundingFrequency: 'quarterly',
          notificationsEnabled: true,
        });
        await harness.current.refreshIfStale();
        harness.rerender();
        expect(loadSpy).toHaveBeenCalledTimes(1);
        expect(harness.current.data!.recurringDeposits[0].bankName).toBe('Axis RD Updated');

        await db.run(
          "UPDATE recurring_deposits SET schedule_generated_through = '2026-08-01' WHERE id = ?",
          [rd.id],
        );
        await db.run(
          "DELETE FROM recurring_deposit_transactions WHERE rd_id = ? AND local_date > '2026-08-01'",
          [rd.id],
        );
        await generateDueRecurringDepositPending(db);
        await harness.current.refresh();
        harness.rerender();

        const pending = harness.current.data!.rdPending;
        expect(pending.length).toBeGreaterThanOrEqual(3);

        loadSpy.mockClear();
        await updateRecurringDepositPending(db, pending[0].id, {
          amountPaise: 650000,
          localDate: pending[0].scheduledDate,
        });
        await harness.current.refreshIfStale();
        harness.rerender();
        expect(loadSpy).toHaveBeenCalledTimes(1);

        const initialTxCount = harness.current.data!.rdTransactions.length;
        loadSpy.mockClear();
        await acceptRecurringDepositPending(db, pending[0].id);
        await harness.current.refreshIfStale();
        harness.rerender();
        expect(loadSpy).toHaveBeenCalledTimes(1);
        expect(harness.current.data!.rdTransactions).toHaveLength(initialTxCount + 1);
        expect(harness.current.data!.rdTransactions.some((t) => t.amountPaise === 650000)).toBe(
          true,
        );

        loadSpy.mockClear();
        await skipRecurringDepositPending(db, pending[1].id);
        await harness.current.refreshIfStale();
        harness.rerender();
        expect(loadSpy).toHaveBeenCalledTimes(1);
      } finally {
        loadSpy.mockRestore();
        harness.unmount();
      }
    });

    it('triggers single reloads for MF create, edit, transaction updates, and refreshes Home when MF operation notifies all', async () => {
      const invLoadSpy = jest.spyOn(financeLoaders, 'loadInvestmentsDataFromDb');
      const homeLoadSpy = jest.spyOn(financeLoaders, 'loadHomeDataFromDb');

      const invHarness = createHookHarness(useInvestmentsData, true as boolean);
      const homeHarness = createHookHarness(useHomeData, true as boolean);
      try {
        await Promise.all([invHarness.current.refresh(), homeHarness.current.refresh()]);
        invHarness.rerender();
        homeHarness.rerender();

        invLoadSpy.mockClear();
        homeLoadSpy.mockClear();

        const mf = await createMutualFund(
          db,
          {
            name: 'Nifty 50 SIP',
            category: 'index_fund',
            investmentType: 'sip',
            startDate: '2025-01-01',
            amountPaise: 500000,
          },
          '2025-03-10',
        );
        await invHarness.current.refreshIfStale();
        invHarness.rerender();
        expect(invLoadSpy).toHaveBeenCalledTimes(1);
        expect(invHarness.current.data!.mutualFunds).toHaveLength(1);

        invLoadSpy.mockClear();
        await updateMutualFund(db, mf.id, {
          name: 'Nifty 50 Direct',
          category: 'index_fund',
          investmentType: 'sip',
          startDate: '2025-01-01',
          amountPaise: 500000,
          notes: 'Core holding',
        });
        await invHarness.current.refreshIfStale();
        invHarness.rerender();
        expect(invLoadSpy).toHaveBeenCalledTimes(1);
        expect(invHarness.current.data!.mutualFunds[0].name).toBe('Nifty 50 Direct');

        // MF transaction addition and deletion
        invLoadSpy.mockClear();
        await addMutualFundInvestment(db, mf.id, {
          amountPaise: 250000,
          transactionDate: '2025-03-11',
          transactionType: 'lumpsum',
        });
        await invHarness.current.refreshIfStale();
        invHarness.rerender();
        expect(invLoadSpy).toHaveBeenCalledTimes(1);
        const extraTx = invHarness.current.data!.mfTransactions.find(
          (tx) => tx.amountPaise === 250000,
        );
        expect(extraTx).toBeDefined();

        invLoadSpy.mockClear();
        await deleteMutualFundTransaction(db, extraTx!.id);
        await invHarness.current.refreshIfStale();
        invHarness.rerender();
        expect(invLoadSpy).toHaveBeenCalledTimes(1);

        // MF operation that notifies 'all' refreshes both Investments and Home once each
        await generateDueMutualFundPending(db, '2025-04-10');
        await invHarness.current.refresh();
        invHarness.rerender();
        const pendingMf = invHarness.current.data!.mfPending;
        expect(pendingMf.length).toBeGreaterThanOrEqual(1);

        invLoadSpy.mockClear();
        homeLoadSpy.mockClear();
        await updateMutualFundPending(db, pendingMf[0].id, {
          amountPaise: 550000,
          scheduledDate: pendingMf[0].scheduledDate,
        });
        await invHarness.current.refreshIfStale();
        invHarness.rerender();
        homeHarness.rerender();
        expect(invLoadSpy).toHaveBeenCalledTimes(1);
        expect(homeLoadSpy).toHaveBeenCalledTimes(1);
      } finally {
        invLoadSpy.mockRestore();
        homeLoadSpy.mockRestore();
        invHarness.unmount();
        homeHarness.unmount();
      }
    });

    it('runs pending generation on initial load, date rollover, and RD schedule edit/resume while skipping redundant same-day reloads', async () => {
      const genRdSpy = jest.spyOn(rdRepo, 'generateDueRecurringDepositPending');
      const genMfSpy = jest.spyOn(mfRepo, 'generateDueMutualFundPending');
      const todaySpy = jest.spyOn(dateUtils, 'toLocalDateString').mockReturnValue('2026-11-27');

      try {
        // 1. Initial load runs both generators once
        await financeLoaders.loadInvestmentsDataFromDb();
        expect(genRdSpy).toHaveBeenCalledTimes(1);
        expect(genMfSpy).toHaveBeenCalledTimes(1);

        // 2. Same-day FD create + reload skips redundant pending generation
        genRdSpy.mockClear();
        genMfSpy.mockClear();
        await createFixedDeposit(db, {
          bankName: 'HDFC FD',
          principalPaise: 1000000,
          interestRate: 7.0,
          startDate: '2026-01-01',
          tenure: { years: 1, months: 0, days: 0 },
          maturityDate: '2027-01-01',
          payoutType: 'cumulative',
          compoundingFrequency: 'quarterly',
        });
        await financeLoaders.loadInvestmentsDataFromDb();
        expect(genRdSpy).toHaveBeenCalledTimes(0);
        expect(genMfSpy).toHaveBeenCalledTimes(0);

        // 3. Date rollover (e.g. app resume next day) re-runs pending generation without duplicating existing entries
        const rd = await createRecurringDeposit(db, {
          bankName: 'Rollover RD',
          instalmentPaise: 300000,
          instalmentFrequency: 'monthly',
          interestRate: 7.0,
          startDate: '2026-10-01',
          tenure: { years: 1, months: 0, days: 0 },
          maturityDate: '2027-10-01',
          compoundingFrequency: 'quarterly',
          notificationsEnabled: true,
        });
        todaySpy.mockReturnValue('2026-12-02');
        genRdSpy.mockClear();
        genMfSpy.mockClear();
        const afterRollover = await financeLoaders.loadInvestmentsDataFromDb();
        expect(genRdSpy).toHaveBeenCalledTimes(1);
        expect(genMfSpy).toHaveBeenCalledTimes(1);
        expect(
          afterRollover.rdPending.filter(
            (p) => p.rdId === rd.id && p.scheduledDate === '2026-12-01',
          ),
        ).toHaveLength(1);

        // Reload again on the same rolled-over date does not duplicate or re-run generators
        genRdSpy.mockClear();
        genMfSpy.mockClear();
        const sameDayAgain = await financeLoaders.loadInvestmentsDataFromDb();
        expect(genRdSpy).toHaveBeenCalledTimes(0);
        expect(genMfSpy).toHaveBeenCalledTimes(0);
        expect(
          sameDayAgain.rdPending.filter(
            (p) => p.rdId === rd.id && p.scheduledDate === '2026-12-01',
          ),
        ).toHaveLength(1);

        // 4. RD schedule edit invalidates the guard even on the same date
        await updateRecurringDeposit(db, rd.id, {
          bankName: 'Rollover RD',
          instalmentPaise: 300000,
          instalmentFrequency: 'monthly',
          interestRate: 7.0,
          startDate: '2026-10-02',
          tenure: { years: 1, months: 0, days: 0 },
          maturityDate: '2027-10-02',
          compoundingFrequency: 'quarterly',
          notificationsEnabled: true,
        });
        genRdSpy.mockClear();
        genMfSpy.mockClear();
        await financeLoaders.loadInvestmentsDataFromDb();
        expect(genRdSpy).toHaveBeenCalledTimes(1);
        expect(genMfSpy).toHaveBeenCalledTimes(1);

        // 5. RD pause + resume invalidates the guard on resume
        await setRecurringDepositPaused(db, rd.id, true, '2026-12-02');
        await setRecurringDepositPaused(db, rd.id, false, '2026-12-02');
        genRdSpy.mockClear();
        genMfSpy.mockClear();
        await financeLoaders.loadInvestmentsDataFromDb();
        expect(genRdSpy).toHaveBeenCalledTimes(1);
        expect(genMfSpy).toHaveBeenCalledTimes(1);
      } finally {
        genRdSpy.mockRestore();
        genMfSpy.mockRestore();
        todaySpy.mockRestore();
      }
    });
  });
});
