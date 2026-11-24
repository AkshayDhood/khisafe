import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import type { DbClient } from '../src/core/database/connection/adapter';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import * as expoClient from '../src/core/database/connection/expoClient';
import { createFixedDeposit } from '../src/core/database/repositories/fixedDeposits';
import { useInvestmentsData } from '../src/features/investments/hooks/useInvestmentsData';
import { summarizeFixedDeposits } from '../src/features/investments/services/fixedDeposits';
import {
  combineInvestmentSummaries,
  summarizeRecurringDeposits,
} from '../src/features/investments/services/recurringDeposits';
import { summarizeMutualFunds } from '../src/features/investments/services/mutualFunds';
import { createHookHarness } from './setup/hookTestRunner';
import { toLocalDateString } from '../src/shared/utils/dates';

describe('Investments Module Loading and Empty State Verification', () => {
  let db: DbClient;

  beforeEach(async () => {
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
});
