import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import type { DbClient } from '../src/core/database/connection/adapter';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import * as expoClient from '../src/core/database/connection/expoClient';
import {
  createTransaction,
  deleteTransaction,
} from '../src/core/database/repositories/transactions';
import { createAccount, listAccounts } from '../src/core/database/repositories/accounts';
import { listCategories } from '../src/core/database/repositories/categories';
import { useHomeData } from '../src/features/home/hooks/useHomeData';
import { createHookHarness } from './setup/hookTestRunner';
import { toLocalDateString } from '../src/shared/utils/dates';

describe('Home Dashboard Data Refresh and State Synchronization Tests', () => {
  let db: DbClient;
  let bankAccountId: string;
  let secondBankAccountId: string;
  let creditCardAccountId: string;
  let expenseCategoryId: string;
  let incomeCategoryId: string;
  const today = toLocalDateString();

  beforeEach(async () => {
    db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);

    const accounts = await listAccounts(db);
    bankAccountId = accounts[0].id; // opening balance typically 0 or seeded

    // Create a funded savings account
    const secondAccount = await createAccount(db, {
      name: 'Main Savings',
      type: 'savings',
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
});
