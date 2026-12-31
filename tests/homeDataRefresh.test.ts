import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import type { DbClient } from '../src/core/database/connection/adapter';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import * as expoClient from '../src/core/database/connection/expoClient';
import * as financeLoaders from '../src/core/data/financeLoaders';
import { notifyDataChanged } from '../src/core/database/initialization/notify';
import {
  createTransaction,
  deleteTransaction,
  updateTransaction,
} from '../src/core/database/repositories/transactions';
import { createAccount, listAccounts } from '../src/core/database/repositories/accounts';
import * as accountRepo from '../src/core/database/repositories/accounts';
import { listCategories } from '../src/core/database/repositories/categories';
import * as budgetRepo from '../src/core/database/repositories/budgets';
import * as recurringRepo from '../src/core/database/repositories/recurring';
import { useHomeData } from '../src/features/home/hooks/useHomeData';
import { createHookHarness } from './setup/hookTestRunner';
import * as dateUtils from '../src/shared/utils/dates';
import { AppState, type AppStateStatus } from 'react-native';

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

describe('Home Dashboard Data Refresh and State Synchronization Tests', () => {
  let db: DbClient;
  let bankAccountId: string;
  let secondBankAccountId: string;
  let creditCardAccountId: string;
  let expenseCategoryId: string;
  let incomeCategoryId: string;
  const today = dateUtils.toLocalDateString();

  beforeEach(async () => {
    jest.mocked(AppState.addEventListener).mockImplementation(() => ({ remove: jest.fn() }));
    db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);

    const accounts = await listAccounts(db);
    bankAccountId = accounts[0].id; // opening balance typically 0 or seeded

    // Create a funded second bank account
    const secondAccount = await createAccount(db, {
      name: 'Main Bank 2',
      type: 'bank',
      openingBalancePaise: 10000000, // ₹1,00,000
    });
    secondBankAccountId = secondAccount.id;

    // Create a credit card account
    const cardAccount = await createAccount(db, {
      name: 'Platinum Card',
      type: 'credit_card',
      openingBalancePaise: 0,
    });
    creditCardAccountId = cardAccount.id;

    const categories = await listCategories(db);
    const expenseCat = categories.find((c) => c.kind === 'expense');
    const incomeCat = categories.find((c) => c.kind === 'income');
    expenseCategoryId = expenseCat ? expenseCat.id : categories[0].id;
    incomeCategoryId = incomeCat ? incomeCat.id : categories[0].id;

    jest.spyOn(expoClient, 'getDatabase').mockResolvedValue(db);
  });

  describe('Initial Home Dashboard Load', () => {
    it('shares in-flight Home and snapshot reads without delaying either loader', async () => {
      const accountsSpy = jest.spyOn(accountRepo, 'listAccounts');
      const budgetsSpy = jest.spyOn(budgetRepo, 'listBudgets');
      const overallBudgetSpy = jest.spyOn(budgetRepo, 'getOverallMonthlyBudget');
      const recurringSpy = jest.spyOn(recurringRepo, 'listRecurring');

      try {
        const [sharedData, homeResult] = await Promise.all([
          financeLoaders.loadDashboardSharedData(db, dateUtils.yearMonthOf(today)),
          financeLoaders.loadHomeDataFromDb(),
        ]);

        expect(sharedData.accounts.length).toBeGreaterThan(0);
        expect(homeResult.homeData.accountBalances.length).toBeGreaterThan(0);
        expect(accountsSpy).toHaveBeenCalledTimes(1);
        expect(budgetsSpy).toHaveBeenCalledTimes(1);
        expect(overallBudgetSpy).toHaveBeenCalledTimes(1);
        expect(recurringSpy).toHaveBeenCalledTimes(1);
      } finally {
        accountsSpy.mockRestore();
        budgetsSpy.mockRestore();
        overallBudgetSpy.mockRestore();
        recurringSpy.mockRestore();
      }
    });

    it('successfully loads dashboard data with accurate initial balances and totals', async () => {
      const harness = createHookHarness(useHomeData, true as boolean);
      await harness.current.refresh();
      harness.rerender();

      expect(harness.current.loading).toBe(false);
      expect(harness.current.error).toBeNull();
      expect(harness.current.data).not.toBeNull();

      const data = harness.current.data!;
      expect(data.currentDate).toBe(today);
      expect(data.totals?.expensePaise).toBe(0);
      expect(data.totals?.incomePaise).toBe(0);
      expect(data.dailyTotals?.expensePaise).toBe(0);
      expect(data.dailyTotals?.incomePaise).toBe(0);

      // Available balance matches sum of non-credit-card active accounts (100,000 paise = ₹1000 + seeded)
      const nonCardBalances = data.accountBalances
        .filter((a) => a.account.type !== 'credit_card')
        .reduce((sum, a) => sum + a.balance, 0);
      expect(nonCardBalances).toBeGreaterThanOrEqual(10000000);

      harness.unmount();
    });
  });

  describe('Transaction Creation Dated Today Updates Home Dashboard', () => {
    it('immediately reflects a newly created expense in today totals, month totals, recent list, and balance', async () => {
      const harness = createHookHarness(useHomeData, true as boolean);
      await harness.current.refresh();
      harness.rerender();

      const initialAvailableBalance = harness.current
        .data!.accountBalances.filter((a) => a.account.type !== 'credit_card')
        .reduce((sum, a) => sum + a.balance, 0);
      const initialTodayExpense = harness.current.data!.dailyTotals?.expensePaise ?? 0;
      const initialMonthExpense = harness.current.data!.totals?.expensePaise ?? 0;

      // Add ₹500 (50,000 paise) expense dated today
      const expenseAmount = 50000;
      const createdTx = await createTransaction(db, {
        type: 'expense',
        amountPaise: expenseAmount,
        accountId: secondBankAccountId,
        categoryId: expenseCategoryId,
        localDate: today,
        merchant: 'Supermarket',
      });

      // Await refresh
      await harness.current.refresh();
      harness.rerender();

      const data = harness.current.data!;

      // 1. Today spending increased
      expect(data.dailyTotals?.expensePaise).toBe(initialTodayExpense + expenseAmount);

      // 2. Month spending increased
      expect(data.totals?.expensePaise).toBe(initialMonthExpense + expenseAmount);

      // 3. Available balance decreased
      const newAvailableBalance = data.accountBalances
        .filter((a) => a.account.type !== 'credit_card')
        .reduce((sum, a) => sum + a.balance, 0);
      expect(newAvailableBalance).toBe(initialAvailableBalance - expenseAmount);

      // 4. Recent transactions contains the new transaction at index 0
      expect(data.recentTransactions.length).toBeGreaterThan(0);
      expect(data.recentTransactions[0].id).toBe(createdTx.id);
      expect(data.recentTransactions[0].amountPaise).toBe(expenseAmount);
      expect(data.recentTransactions[0].merchant).toBe('Supermarket');

      harness.unmount();
    });

    it('immediately reflects an income transaction in month totals and available balance', async () => {
      const harness = createHookHarness(useHomeData, true as boolean);
      await harness.current.refresh();
      harness.rerender();

      const initialIncome = harness.current.data!.totals?.incomePaise ?? 0;
      const initialBalance = harness.current.data!.accountBalances.filter(
        (a) => a.account.id === secondBankAccountId,
      )[0].balance;

      const salaryAmount = 2500000; // ₹25,000
      await createTransaction(db, {
        type: 'income',
        amountPaise: salaryAmount,
        accountId: secondBankAccountId,
        categoryId: incomeCategoryId,
        localDate: today,
        note: 'Monthly salary',
      });

      await harness.current.refresh();
      harness.rerender();

      const data = harness.current.data!;
      expect(data.totals?.incomePaise).toBe(initialIncome + salaryAmount);
      expect(data.dailyTotals?.incomePaise).toBe(salaryAmount);

      const updatedAccount = data.accountBalances.find((a) => a.account.id === secondBankAccountId);
      expect(updatedAccount?.balance).toBe(initialBalance + salaryAmount);

      harness.unmount();
    });

    it('handles transfer between accounts accurately without changing overall spending', async () => {
      const harness = createHookHarness(useHomeData, true as boolean);
      await harness.current.refresh();
      harness.rerender();

      const initialExpense = harness.current.data!.totals?.expensePaise ?? 0;
      const transferAmount = 200000; // ₹2,000

      await createTransaction(db, {
        type: 'transfer',
        amountPaise: transferAmount,
        accountId: secondBankAccountId,
        counterpartyAccountId: bankAccountId,
        localDate: today,
      });

      await harness.current.refresh();
      harness.rerender();

      const data = harness.current.data!;
      // Transfers must NOT be counted as expenses
      expect(data.totals?.expensePaise).toBe(initialExpense);

      const sourceAccount = data.accountBalances.find((a) => a.account.id === secondBankAccountId)!;
      const targetAccount = data.accountBalances.find((a) => a.account.id === bankAccountId)!;

      // Source was deducted, target was credited
      expect(sourceAccount.balance).toBe(10000000 - transferAmount);
      expect(targetAccount.balance).toBe(transferAmount);

      harness.unmount();
    });

    it('handles refunds by deducting from expense totals and restoring balance', async () => {
      const harness = createHookHarness(useHomeData, true as boolean);
      await harness.current.refresh();
      harness.rerender();

      // Create initial expense
      const original = await createTransaction(db, {
        type: 'expense',
        amountPaise: 100000, // ₹1,000
        accountId: secondBankAccountId,
        categoryId: expenseCategoryId,
        localDate: today,
      });

      // Apply partial refund of ₹400 (40,000 paise)
      await createTransaction(db, {
        type: 'refund',
        amountPaise: 40000,
        accountId: secondBankAccountId,
        linkedTransactionId: original.id,
        localDate: today,
      });

      await harness.current.refresh();
      harness.rerender();

      const data = harness.current.data!;
      // Net expense for today = 100000 - 40000 = 60000
      expect(data.dailyTotals?.expensePaise).toBe(60000);
      expect(data.totals?.expensePaise).toBe(60000);

      // Account balance = 10000000 - 100000 + 40000 = 9940000
      const account = data.accountBalances.find((a) => a.account.id === secondBankAccountId)!;
      expect(account.balance).toBe(9940000);

      harness.unmount();
    });

    it('correctly updates credit card dues when a credit card expense is created', async () => {
      const harness = createHookHarness(useHomeData, true as boolean);
      await harness.current.refresh();
      harness.rerender();

      expect(harness.current.data!.dues).toBe(0);

      // Create an expense charged to the credit card
      await createTransaction(db, {
        type: 'expense',
        amountPaise: 350000, // ₹3,500
        accountId: creditCardAccountId,
        categoryId: expenseCategoryId,
        localDate: today,
      });

      await harness.current.refresh();
      harness.rerender();

      expect(harness.current.data!.dues).toBe(350000);

      harness.unmount();
    });

    it('immediately reflects transaction deletion in dashboard totals and balance', async () => {
      const created = await createTransaction(db, {
        type: 'expense',
        amountPaise: 75000, // ₹750
        accountId: secondBankAccountId,
        categoryId: expenseCategoryId,
        localDate: today,
      });

      const harness = createHookHarness(useHomeData, true as boolean);
      await harness.current.refresh();
      harness.rerender();

      expect(harness.current.data!.dailyTotals?.expensePaise).toBe(75000);

      // Now delete the transaction
      await deleteTransaction(db, created.id);

      await harness.current.refresh();
      harness.rerender();

      expect(harness.current.data!.dailyTotals?.expensePaise).toBe(0);
      const account = harness.current.data!.accountBalances.find(
        (a) => a.account.id === secondBankAccountId,
      )!;
      expect(account.balance).toBe(10000000);

      harness.unmount();
    });
  });

  describe('Focus and Navigation State Synchronization', () => {
    it('refreshes home data when enabled transitions to true after transactions were added while disabled', async () => {
      // Step 1: Initialize hook while enabled (Home tab)
      const harness = createHookHarness(useHomeData, true as boolean);
      await harness.current.refresh();
      harness.rerender();

      expect(harness.current.data!.dailyTotals?.expensePaise).toBe(0);

      // Step 2: Navigate away (user switches to Transactions tab: enabled = false)
      harness.rerender(false);
      expect(harness.current.data!.dailyTotals?.expensePaise).toBe(0);

      // Step 3: Transaction is created while on another tab
      await createTransaction(db, {
        type: 'expense',
        amountPaise: 120000, // ₹1,200
        accountId: secondBankAccountId,
        categoryId: expenseCategoryId,
        localDate: today,
      });

      // Step 4: User navigates back to Home (enabled = true)
      harness.rerender(true);
      await harness.current.refresh();
      harness.rerender();

      // Home data is immediately fresh!
      expect(harness.current.data!.dailyTotals?.expensePaise).toBe(120000);
      expect(harness.current.data!.totals?.expensePaise).toBe(120000);

      harness.unmount();
    });
  });

  describe('Ledger History and Cumulative Account Balance Calculation', () => {
    it('computes account balance using all historical transactions across multiple months', async () => {
      // Transaction in prior month
      await createTransaction(db, {
        type: 'expense',
        amountPaise: 300000, // ₹3,000 in previous month
        accountId: secondBankAccountId,
        categoryId: expenseCategoryId,
        localDate: '2026-10-15',
      });

      // Transaction in current month
      await createTransaction(db, {
        type: 'expense',
        amountPaise: 200000, // ₹2,000 in current month
        accountId: secondBankAccountId,
        categoryId: expenseCategoryId,
        localDate: today,
      });

      const harness = createHookHarness(useHomeData, true as boolean);
      await harness.current.refresh();
      harness.rerender();

      const account = harness.current.data!.accountBalances.find(
        (a) => a.account.id === secondBankAccountId,
      )!;
      // Opening balance (10,000,000) - prior month (300,000) - current month (200,000) = 9,500,000
      expect(account.balance).toBe(9500000);

      // Current month expense total should ONLY count the current month transaction (200,000)
      expect(harness.current.data!.totals?.expensePaise).toBe(200000);

      harness.unmount();
    });
  });

  describe('Single-Flight Coalescing and Post-Save Refresh Count', () => {
    it('triggers only one loadHomeDataFromDb call on transaction create and edit', async () => {
      const loadSpy = jest.spyOn(financeLoaders, 'loadHomeDataFromDb');
      const harness = createHookHarness(useHomeData, true as boolean);
      try {
        await harness.current.refresh();
        harness.rerender();

        loadSpy.mockClear();
        const created = await createTransaction(db, {
          type: 'expense',
          amountPaise: 50000,
          accountId: secondBankAccountId,
          categoryId: expenseCategoryId,
          localDate: today,
        });
        await new Promise((r) => setTimeout(r, 20));
        harness.rerender();
        expect(loadSpy).toHaveBeenCalledTimes(1);
        expect(harness.current.data!.totals?.expensePaise).toBe(50000);

        loadSpy.mockClear();
        await updateTransaction(db, created.id, {
          type: 'expense',
          amountPaise: 85000,
          accountId: secondBankAccountId,
          categoryId: expenseCategoryId,
          localDate: today,
        });
        await new Promise((r) => setTimeout(r, 20));
        harness.rerender();
        expect(loadSpy).toHaveBeenCalledTimes(1);
        expect(harness.current.data!.totals?.expensePaise).toBe(85000);
      } finally {
        loadSpy.mockRestore();
        harness.unmount();
      }
    });

    it('coalesces concurrent refreshes and executes a trailing refresh when notified mid-flight', async () => {
      const harness = createHookHarness(useHomeData, true as boolean);
      await harness.current.refresh();
      harness.rerender();

      const initialResult = await financeLoaders.loadHomeDataFromDb();
      let resolveFirst!: (
        val: Awaited<ReturnType<typeof financeLoaders.loadHomeDataFromDb>>,
      ) => void;
      const realLoad = financeLoaders.loadHomeDataFromDb;
      let callCount = 0;
      const loadSpy = jest
        .spyOn(financeLoaders, 'loadHomeDataFromDb')
        .mockImplementation(async () => {
          callCount += 1;
          if (callCount === 1) {
            return new Promise((resolve) => {
              resolveFirst = resolve;
            });
          }
          return realLoad();
        });

      try {
        const firstRefresh = harness.current.refresh();
        const secondRefresh = harness.current.refresh();
        const txPromise = createTransaction(db, {
          type: 'expense',
          amountPaise: 42000,
          accountId: secondBankAccountId,
          categoryId: expenseCategoryId,
          localDate: today,
        });

        await new Promise((r) => setTimeout(r, 20));
        resolveFirst(initialResult);
        await Promise.all([firstRefresh, secondRefresh, txPromise]);
        harness.rerender();

        expect(loadSpy).toHaveBeenCalledTimes(2);
        expect(harness.current.data!.totals?.expensePaise).toBe(42000);
      } finally {
        loadSpy.mockRestore();
        harness.unmount();
      }
    });

    it('shares in-flight promise for duplicate refresh requests without triggering a second reload', async () => {
      const harness = createHookHarness(useHomeData, true as boolean);
      await harness.current.refresh();
      harness.rerender();

      const initialResult = await financeLoaders.loadHomeDataFromDb();
      let resolveFirst!: (
        val: Awaited<ReturnType<typeof financeLoaders.loadHomeDataFromDb>>,
      ) => void;
      const loadSpy = jest.spyOn(financeLoaders, 'loadHomeDataFromDb').mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      );

      try {
        const firstRefresh = harness.current.refresh();
        const duplicateRefresh = harness.current.refresh();
        const thirdRefresh = harness.current.refresh();

        await new Promise((r) => setTimeout(r, 10));
        expect(loadSpy).toHaveBeenCalledTimes(1);

        resolveFirst(initialResult);
        await Promise.all([firstRefresh, duplicateRefresh, thirdRefresh]);

        expect(loadSpy).toHaveBeenCalledTimes(1);
      } finally {
        loadSpy.mockRestore();
        harness.unmount();
      }
    });

    it('coalesces multiple mid-flight notifications into one trailing refresh and never loses a notification during trailing run', async () => {
      const harness = createHookHarness(useHomeData, true as boolean);
      await harness.current.refresh();
      harness.rerender();

      const initialResult = await financeLoaders.loadHomeDataFromDb();
      const realLoad = financeLoaders.loadHomeDataFromDb;
      let resolveFirst!: (
        val: Awaited<ReturnType<typeof financeLoaders.loadHomeDataFromDb>>,
      ) => void;
      let resolveSecond!: (
        val: Awaited<ReturnType<typeof financeLoaders.loadHomeDataFromDb>>,
      ) => void;
      let callCount = 0;

      const loadSpy = jest
        .spyOn(financeLoaders, 'loadHomeDataFromDb')
        .mockImplementation(async () => {
          callCount += 1;
          if (callCount === 1) {
            return new Promise((resolve) => {
              resolveFirst = resolve;
            });
          }
          if (callCount === 2) {
            return new Promise((resolve) => {
              resolveSecond = resolve;
            });
          }
          return realLoad();
        });

      try {
        const firstRefresh = harness.current.refresh();
        await new Promise((r) => setTimeout(r, 10));

        // Multiple notifications during active refresh coalesce into one trailing refresh
        const n1 = notifyDataChanged('transactions');
        const n2 = notifyDataChanged('accounts');
        const n3 = notifyDataChanged('budgets');
        await new Promise((r) => setTimeout(r, 10));

        let firstResolved = false;
        void firstRefresh.then(() => {
          firstResolved = true;
        });

        resolveFirst(initialResult);
        await new Promise((r) => setTimeout(r, 10));
        expect(callCount).toBe(2);
        // Caller must not resolve until trailing refresh completes
        expect(firstResolved).toBe(false);

        // Notification arriving while the trailing refresh is running triggers another trailing run
        const txPromise = createTransaction(db, {
          type: 'expense',
          amountPaise: 77000,
          accountId: secondBankAccountId,
          categoryId: expenseCategoryId,
          localDate: today,
        });
        await new Promise((r) => setTimeout(r, 10));
        resolveSecond(initialResult);

        await Promise.all([firstRefresh, n1, n2, n3, txPromise]);
        harness.rerender();

        expect(callCount).toBe(3);
        expect(harness.current.data!.totals?.expensePaise).toBe(77000);
      } finally {
        loadSpy.mockRestore();
        harness.unmount();
      }
    });

    it('coalesces an SMS and transaction change into one Home reload', async () => {
      const harness = createHookHarness(useHomeData, true as boolean);
      await harness.current.refresh();
      harness.rerender();
      const loadSpy = jest.spyOn(financeLoaders, 'loadHomeDataFromDb');

      await notifyDataChanged(['sms', 'transactions']);

      expect(loadSpy).toHaveBeenCalledTimes(1);
      loadSpy.mockRestore();
      harness.unmount();
    });

    it('refreshes Home after returning to the foreground on a new date', async () => {
      let onAppStateChange: ((state: AppStateStatus) => void) | undefined;
      jest.mocked(AppState.addEventListener).mockImplementation((_event, listener) => {
        onAppStateChange = listener as (state: AppStateStatus) => void;
        return { remove: jest.fn() };
      });
      const dateSpy = jest.spyOn(dateUtils, 'toLocalDateString').mockReturnValue(today);
      const harness = createHookHarness(useHomeData, true as boolean);
      await harness.current.refresh();
      harness.rerender();
      const loadSpy = jest.spyOn(financeLoaders, 'loadHomeDataFromDb');

      dateSpy.mockReturnValue(dateUtils.addDays(today, 1));
      onAppStateChange?.('active');
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(loadSpy).toHaveBeenCalledTimes(1);
      loadSpy.mockRestore();
      dateSpy.mockRestore();
      jest.mocked(AppState.addEventListener).mockImplementation(() => ({ remove: jest.fn() }));
      harness.unmount();
    });
  });
});
