import { describe, expect, it, jest } from '@jest/globals';
import React, { act, startTransition } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { AppState, type AppStateStatus } from 'react-native';
import * as expoClient from '../src/core/database/connection/expoClient';
import * as readiness from '../src/core/database/connection/databaseReadiness';
import * as notifications from '../src/core/database/initialization/notify';
import { migrate } from '../src/core/database/initialization/migrate';
import { notifyDataChanged, onDataChanged } from '../src/core/database/initialization/notify';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import { createAccount, listAccounts } from '../src/core/database/repositories/accounts';
import { listCategories } from '../src/core/database/repositories/categories';
import * as accountRepo from '../src/core/database/repositories/accounts';
import * as budgetRepo from '../src/core/database/repositories/budgets';
import * as categoryRepo from '../src/core/database/repositories/categories';
import { createFixedDeposit } from '../src/core/database/repositories/fixedDeposits';
import { addRepayment, createLoan } from '../src/core/database/repositories/loans';
import * as recurringRepo from '../src/core/database/repositories/recurring';
import * as settingsRepo from '../src/core/database/repositories/settings';
import * as smsReviewRepo from '../src/core/database/repositories/smsReview';
import {
  createTransaction,
  insertTransaction,
} from '../src/core/database/repositories/transactions';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import { useKhisafeSnapshot } from '../src/features/home/hooks/useKhisafeSnapshot';
import { useHomeData } from '../src/features/home/hooks/useHomeData';
import * as dateUtils from '../src/shared/utils/dates';
import { createHookHarness } from './setup/hookTestRunner';

jest.mock('react-native', () => ({
  AppState: {
    addEventListener: jest.fn(() => ({ remove: jest.fn() })),
  },
  Platform: {
    OS: 'android',
  },
  PermissionsAndroid: {
    PERMISSIONS: {
      RECEIVE_SMS: 'android.permission.RECEIVE_SMS',
      READ_SMS: 'android.permission.READ_SMS',
    },
    check: jest.fn(async () => false),
  },
  NativeModules: {},
}));

describe('Notification Scope Contract & Snapshot Isolation', () => {
  it('keeps state and its ref redacted when React replays queued account updates after lock', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    const account = (await listAccounts(db))[0];
    await settingsRepo.setLastUsedAccountForPaymentMethod(db, 'cash', account.id);
    const dbSpy = jest.spyOn(expoClient, 'getDatabase').mockResolvedValue(db);
    const refs: { current: unknown }[] = [];
    const originalUseRef = React.useRef;
    const refSpy = jest.spyOn(React, 'useRef').mockImplementation((value: unknown) => {
      const ref = originalUseRef(value);
      refs.push(ref);
      return ref;
    });
    const previousActEnvironment = Reflect.get(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    let current!: ReturnType<typeof useKhisafeSnapshot>;
    let renderer!: ReactTestRenderer;
    function Probe() {
      current = useKhisafeSnapshot();
      return null;
    }
    try {
      await act(async () => {
        renderer = create(React.createElement(Probe));
      });
      await act(async () => {
        await current.refresh();
      });
      const before = current.snapshot!;
      expect(before.accounts.length).toBeGreaterThan(0);
      const snapshotRef = refs.find((ref) => ref.current === before);
      expect(snapshotRef).toBeDefined();
      await act(async () => {
        startTransition(() => {
          current.updateLastUsedAccountInSnapshot('cash', 'first-account');
          current.updateLastUsedAccountInSnapshot('cash', 'second-account');
        });
        current.setLocked(true);
        current.setLocked(true);
        current.updateLastUsedAccountInSnapshot('cash', 'after-lock');
      });
      expect(current.snapshot?.accounts).toEqual([]);
      expect(current.snapshot?.lastUsedAccountsByPaymentMethod).toBeUndefined();
      expect(snapshotRef?.current).toBe(current.snapshot);
      expect(snapshotRef?.current).toMatchObject({
        accounts: [],
        overallMonthlyBudgetPaise: null,
      });
      expect(snapshotRef?.current).not.toBe(before);

      await act(async () => {
        current.setLocked(false);
        await current.refresh();
      });
      expect(current.snapshot?.accounts.length).toBeGreaterThan(0);
      await act(async () => {
        current.updateLastUsedAccountInSnapshot('cash', 'valid-account');
      });
      expect(current.snapshot?.lastUsedAccountsByPaymentMethod?.cash).toBe('valid-account');
      expect(snapshotRef?.current).toBe(current.snapshot);
    } finally {
      if (renderer) {
        await act(async () => renderer.unmount());
      }
      Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', previousActEnvironment);
      refSpy.mockRestore();
      dbSpy.mockRestore();
    }
  });

  it('reconciles missed native SMS on foreground without a same-date snapshot reload', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    const listeners = new Set<(state: AppStateStatus) => void>();
    const appStateSpy = jest.mocked(AppState.addEventListener).mockImplementation((_event, fn) => {
      const listener = fn as (state: AppStateStatus) => void;
      listeners.add(listener);
      return {
        remove: () => {
          listeners.delete(listener);
        },
      };
    });
    const replaySpy = jest.spyOn(readiness, 'requestDeferredSmsReplay').mockResolvedValue();
    const dbSpy = jest.spyOn(expoClient, 'getDatabase').mockResolvedValue(db);
    const dateSpy = jest.spyOn(dateUtils, 'toLocalDateString').mockReturnValue('2026-11-27');
    const accountSpy = jest.spyOn(accountRepo, 'listAccounts');
    const categorySpy = jest.spyOn(categoryRepo, 'listCategories');
    const settingsSpy = jest.spyOn(settingsRepo, 'getAppSettings');
    const pendingSpy = jest.spyOn(smsReviewRepo, 'listPendingTransactions');
    const originalNotify = notifications.notifyDataChanged;
    let reconciled!: () => void;
    const reconciliation = new Promise<void>((resolve) => {
      reconciled = resolve;
    });
    const notifySpy = jest
      .spyOn(notifications, 'notifyDataChanged')
      .mockImplementation(async (event) => {
        await originalNotify(event);
        reconciled();
      });
    const snapshot = createHookHarness(() => useKhisafeSnapshot(), undefined);
    const home = createHookHarness(useHomeData, true);
    try {
      await snapshot.current.refresh();
      await home.current.refresh();
      snapshot.rerender();
      home.rerender();
      const account = (await listAccounts(db))[0];
      const category = (await listCategories(db)).find((item) => item.kind === 'expense')!;
      listeners.forEach((listener) => listener('background'));
      const inserted = await insertTransaction(db, {
        type: 'expense',
        amountPaise: 12345,
        accountId: account.id,
        categoryId: category.id,
        localDate: '2026-11-27',
      });
      accountSpy.mockClear();
      categorySpy.mockClear();
      settingsSpy.mockClear();
      pendingSpy.mockClear();
      listeners.forEach((listener) => listener('active'));
      await reconciliation;
      home.rerender();

      expect(home.current.data?.recentTransactions.some((item) => item.id === inserted.id)).toBe(
        true,
      );
      expect(categorySpy).not.toHaveBeenCalled();
      expect(settingsSpy).toHaveBeenCalledTimes(1);
      expect(pendingSpy).toHaveBeenCalledTimes(1);
      // Home reloads for a potentially missed transaction; snapshot does not load categories.
      expect(accountSpy).toHaveBeenCalledTimes(1);
    } finally {
      snapshot.unmount();
      home.unmount();
      notifySpy.mockRestore();
      accountSpy.mockRestore();
      categorySpy.mockRestore();
      settingsSpy.mockRestore();
      pendingSpy.mockRestore();
      dateSpy.mockRestore();
      dbSpy.mockRestore();
      replaySpy.mockRestore();
      appStateSpy.mockReset();
      appStateSpy.mockImplementation(() => ({ remove: jest.fn() }));
    }
  });

  it('refreshes the snapshot for a date change after backgrounding', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    await db.run('INSERT INTO app_settings (key, value) VALUES (?, ?)', [
      'overall_monthly_budget_2026-12',
      '12345',
    ]);
    let listener: ((state: AppStateStatus) => void | Promise<void>) | undefined;
    const appStateSpy = jest.mocked(AppState.addEventListener).mockImplementation((_event, fn) => {
      listener = fn as (state: AppStateStatus) => void | Promise<void>;
      return { remove: jest.fn() };
    });
    const dbSpy = jest.spyOn(expoClient, 'getDatabase').mockResolvedValue(db);
    const replaySpy = jest.spyOn(readiness, 'requestDeferredSmsReplay').mockResolvedValue();
    const dateSpy = jest.spyOn(dateUtils, 'toLocalDateString').mockReturnValue('2026-11-30');
    const categorySpy = jest.spyOn(categoryRepo, 'listCategories');
    const budgetSpy = jest.spyOn(budgetRepo, 'getOverallMonthlyBudget');
    const snapshot = createHookHarness(() => useKhisafeSnapshot(), undefined);
    try {
      await snapshot.current.refresh();
      categorySpy.mockClear();
      budgetSpy.mockClear();
      listener?.('background');
      dateSpy.mockReturnValue('2026-12-01');
      await listener?.('active');
      snapshot.rerender();
      expect(categorySpy).toHaveBeenCalledTimes(1);
      expect(budgetSpy).toHaveBeenCalledWith(db, '2026-12');
      expect(snapshot.current.snapshot?.overallMonthlyBudgetPaise).toBe(12345);
    } finally {
      snapshot.unmount();
      categorySpy.mockRestore();
      budgetSpy.mockRestore();
      dateSpy.mockRestore();
      dbSpy.mockRestore();
      replaySpy.mockRestore();
      appStateSpy.mockReset();
      appStateSpy.mockImplementation(() => ({ remove: jest.fn() }));
    }
  });

  it('routes unscoped, scoped, and all-only subscribers according to scope contract', async () => {
    const unscopedCalls: (string | readonly string[] | undefined)[] = [];
    const scopedCalls: (string | readonly string[] | undefined)[] = [];
    const allOnlyCalls: (string | readonly string[] | undefined)[] = [];

    const unsub1 = onDataChanged((scope) => {
      unscopedCalls.push(scope);
    });
    const unsub2 = onDataChanged(
      (scope) => {
        scopedCalls.push(scope);
      },
      ['transactions', 'accounts', 'categories', 'all'],
    );
    const unsub3 = onDataChanged(
      (scope) => {
        allOnlyCalls.push(scope);
      },
      ['all'],
    );

    try {
      await notifyDataChanged('transactions');
      await notifyDataChanged('investments');
      await notifyDataChanged('accounts');
      await notifyDataChanged(['sms', 'transactions']);
      await notifyDataChanged('all');

      expect(unscopedCalls).toEqual([
        'transactions',
        'investments',
        'accounts',
        ['sms', 'transactions'],
        'all',
      ]);
      expect(scopedCalls).toEqual(['transactions', 'accounts', ['sms', 'transactions'], 'all']);
      expect(allOnlyCalls).toEqual(['all']);
    } finally {
      unsub1();
      unsub2();
      unsub3();
    }
  });

  it('does not reload useKhisafeSnapshot on transaction or investment saves, but reloads on accounts and all', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);

    const dbSpy = jest.spyOn(expoClient, 'getDatabase').mockResolvedValue(db);
    const snapshotSettingsSpy = jest.spyOn(settingsRepo, 'getAppSettings');
    const accounts = await listAccounts(db);
    const categories = await listCategories(db);
    const expenseCat = categories.find((c) => c.kind === 'expense') ?? categories[0];

    const harness = createHookHarness(() => useKhisafeSnapshot(), undefined);
    try {
      await harness.current.refresh();
      harness.rerender();
      await new Promise((r) => setTimeout(r, 20));

      snapshotSettingsSpy.mockClear();
      await createTransaction(db, {
        type: 'expense',
        amountPaise: 15000,
        accountId: accounts[0].id,
        categoryId: expenseCat.id,
        localDate: '2026-11-27',
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(snapshotSettingsSpy).toHaveBeenCalledTimes(0);

      snapshotSettingsSpy.mockClear();
      await createFixedDeposit(db, {
        bankName: 'Scope FD',
        principalPaise: 500000,
        interestRate: 7.0,
        startDate: '2026-01-01',
        tenure: { years: 1, months: 0, days: 0 },
        maturityDate: '2027-01-01',
        payoutType: 'cumulative',
        compoundingFrequency: 'quarterly',
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(snapshotSettingsSpy).toHaveBeenCalledTimes(0);

      snapshotSettingsSpy.mockClear();
      await notifyDataChanged('settings');
      expect(snapshotSettingsSpy).toHaveBeenCalledTimes(1);

      snapshotSettingsSpy.mockClear();
      await harness.current.refresh();
      expect(snapshotSettingsSpy).toHaveBeenCalledTimes(1);

      // Account change still refreshes snapshot
      snapshotSettingsSpy.mockClear();
      await createAccount(db, {
        name: 'New Bank',
        type: 'bank',
        openingBalancePaise: 10000,
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(snapshotSettingsSpy).toHaveBeenCalledTimes(1);

      // Explicit 'all' notification still refreshes snapshot
      snapshotSettingsSpy.mockClear();
      await notifyDataChanged('all');
      expect(snapshotSettingsSpy).toHaveBeenCalledTimes(1);
    } finally {
      harness.unmount();
      snapshotSettingsSpy.mockRestore();
      dbSpy.mockRestore();
    }
  });

  it('refreshes only SMS settings and pending rows for an SMS-only change', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);

    const dbSpy = jest.spyOn(expoClient, 'getDatabase').mockResolvedValue(db);
    const accountSpy = jest.spyOn(accountRepo, 'listAccounts');
    const categorySpy = jest.spyOn(categoryRepo, 'listCategories');
    const budgetsSpy = jest.spyOn(budgetRepo, 'listBudgets');
    const overallBudgetSpy = jest.spyOn(budgetRepo, 'getOverallMonthlyBudget');
    const recurringSpy = jest.spyOn(recurringRepo, 'listRecurring');
    const lastUsedAccountsSpy = jest.spyOn(settingsRepo, 'getLastUsedAccountsByPaymentMethod');
    const settingsSpy = jest.spyOn(settingsRepo, 'getAppSettings');
    const pendingSmsSpy = jest.spyOn(smsReviewRepo, 'listPendingTransactions');
    const harness = createHookHarness(() => useKhisafeSnapshot(), undefined);
    try {
      await harness.current.refresh();
      harness.rerender();
      await new Promise((resolve) => setTimeout(resolve, 20));
      accountSpy.mockClear();
      categorySpy.mockClear();
      budgetsSpy.mockClear();
      overallBudgetSpy.mockClear();
      recurringSpy.mockClear();
      lastUsedAccountsSpy.mockClear();
      settingsSpy.mockClear();
      pendingSmsSpy.mockClear();

      await notifyDataChanged('sms');

      expect(accountSpy).not.toHaveBeenCalled();
      expect(categorySpy).not.toHaveBeenCalled();
      expect(budgetsSpy).not.toHaveBeenCalled();
      expect(overallBudgetSpy).not.toHaveBeenCalled();
      expect(recurringSpy).not.toHaveBeenCalled();
      expect(lastUsedAccountsSpy).not.toHaveBeenCalled();
      expect(settingsSpy).toHaveBeenCalledTimes(1);
      expect(pendingSmsSpy).toHaveBeenCalledTimes(1);
    } finally {
      harness.unmount();
      accountSpy.mockRestore();
      categorySpy.mockRestore();
      budgetsSpy.mockRestore();
      overallBudgetSpy.mockRestore();
      recurringSpy.mockRestore();
      lastUsedAccountsSpy.mockRestore();
      settingsSpy.mockRestore();
      pendingSmsSpy.mockRestore();
      dbSpy.mockRestore();
    }
  });

  it('redacts cached snapshot data on lock and reloads it after unlock', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    const account = (await listAccounts(db))[0];
    const category = (await listCategories(db)).find((item) => item.kind === 'expense')!;
    const dateSpy = jest.spyOn(dateUtils, 'toLocalDateString').mockReturnValue('2026-11-27');
    await budgetRepo.saveMonthlyBudget(db, {
      yearMonth: '2026-11',
      overallAmountPaise: 12345,
      categoryBudgets: [{ categoryId: category.id, amountPaise: 5000 }],
    });
    await recurringRepo.createRecurring(db, {
      type: 'expense',
      amountPaise: 100,
      categoryId: category.id,
      accountId: account.id,
      paymentMethod: 'cash',
      frequency: 'monthly',
      nextDueDate: '2026-12-01',
      notes: 'private recurring note',
    });
    await settingsRepo.setDefaultAccount(db, account.id);
    await settingsRepo.setLastUsedAccountForPaymentMethod(db, 'cash', account.id);
    for (const [key, value] of [
      ['sms_last_received_at', 'private-time'],
      ['sms_last_processing_status', 'private-status'],
      ['sms_last_failure_reason', 'private-reason'],
    ]) {
      await db.run(
        `INSERT INTO app_operational_state (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        [key, value, '2026-11-27T00:00:00.000Z'],
      );
    }
    await db.run(
      `INSERT INTO pending_transactions
        (id, fingerprint, suggested_type, amount_paise, local_date, confidence, status, created_at, updated_at)
       VALUES ('pending', 'private-fingerprint', 'expense', 100, '2026-11-27', 75, 'pending', 'x', 'x')`,
    );
    const loan = await createLoan(db, {
      direction: 'lent',
      personName: 'Private person',
      principalPaise: 10000,
      localDate: '2026-11-01',
      accountId: account.id,
    });
    const repayment = await addRepayment(db, {
      loanId: loan.id,
      amountPaise: 1000,
      localDate: '2026-11-27',
      accountId: account.id,
      note: 'private repayment',
    });
    const deposit = await createFixedDeposit(db, {
      bankName: 'Private bank',
      principalPaise: 500000,
      interestRate: 7,
      startDate: '2026-01-01',
      tenure: { years: 1, months: 0, days: 0 },
      maturityDate: '2027-01-01',
      payoutType: 'cumulative',
      compoundingFrequency: 'quarterly',
    });
    const transaction = await insertTransaction(db, {
      type: 'expense',
      amountPaise: 100,
      accountId: account.id,
      categoryId: category.id,
      localDate: '2026-11-27',
    });
    const dbSpy = jest.spyOn(expoClient, 'getDatabase').mockResolvedValue(db);
    const harness = createHookHarness(() => useKhisafeSnapshot(), undefined);
    try {
      await harness.current.refresh();
      harness.rerender();
      const before = harness.current.snapshot!;
      before.transactions = [transaction];
      before.loans = [loan];
      before.repayments = [repayment];
      before.investments = {
        fixedDeposits: [deposit],
        recurringDeposits: [],
        rdTransactions: [],
        rdPending: [],
        mutualFunds: [],
        mfTransactions: [],
        mfSchedules: [],
        mfPending: [],
        mfValuations: [],
        investmentModules: [],
        investmentActivities: [],
      };
      expect(before).toMatchObject({
        overallMonthlyBudgetPaise: 12345,
        defaultAccountId: account.id,
        lastUsedAccountsByPaymentMethod: { cash: account.id },
        smsLastReceivedAt: 'private-time',
        smsLastProcessingStatus: 'private-status',
        smsLastFailureReason: 'private-reason',
      });
      expect(before.accounts.length).toBeGreaterThan(0);
      expect(before.categories.length).toBeGreaterThan(0);
      expect(before.budgets).toHaveLength(1);
      expect(before.recurring).toHaveLength(1);
      expect(before.pendingTransactions).toHaveLength(1);
      expect(before.transactions.length).toBeGreaterThan(0);
      expect(before.loans).toHaveLength(1);
      expect(before.repayments).toHaveLength(1);
      expect(before.investments?.fixedDeposits).toHaveLength(1);
      const snapshotRef = harness.refs.find((ref) => ref?.current === before);
      expect(snapshotRef).toBeDefined();

      harness.current.setLocked(true);
      harness.rerender();
      expect(harness.current.snapshot).toMatchObject({
        accounts: [],
        categories: [],
        transactions: [],
        loans: [],
        repayments: [],
        budgets: [],
        overallMonthlyBudgetPaise: null,
        recurring: [],
        pendingTransactions: [],
        investments: null,
        defaultAccountId: null,
        lastUsedAccountsByPaymentMethod: undefined,
        smsLastReceivedAt: null,
        smsLastProcessingStatus: null,
        smsLastFailureReason: null,
        themeMode: before.themeMode,
        bankAccountOnboardingCompleted: before.bankAccountOnboardingCompleted,
      });
      expect(snapshotRef?.current).toBe(harness.current.snapshot);
      expect(snapshotRef?.current).not.toBe(before);

      harness.current.setLocked(false);
      await new Promise((resolve) => setTimeout(resolve, 20));
      harness.rerender();
      expect(harness.current.snapshot?.accounts.length).toBeGreaterThan(0);
    } finally {
      harness.unmount();
      dbSpy.mockRestore();
      dateSpy.mockRestore();
    }
  });

  it('does not restore snapshot data when a pre-lock refresh completes after lock', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    const dbSpy = jest.spyOn(expoClient, 'getDatabase').mockResolvedValue(db);
    const harness = createHookHarness(() => useKhisafeSnapshot(), undefined);
    try {
      await harness.current.refresh();
      harness.rerender();
      const categories = await listCategories(db);
      let release!: (value: typeof categories) => void;
      let started!: () => void;
      const loading = new Promise<void>((resolve) => {
        started = resolve;
      });
      const categorySpy = jest.spyOn(categoryRepo, 'listCategories').mockImplementationOnce(() => {
        started();
        return new Promise((resolve) => {
          release = resolve;
        });
      });
      try {
        const refresh = harness.current.refresh();
        await loading;
        harness.current.setLocked(true);
        release(categories);
        await refresh;
        harness.rerender();
        expect(harness.current.snapshot?.categories).toEqual([]);
        expect(harness.current.snapshot?.overallMonthlyBudgetPaise).toBeNull();
        expect(harness.refs.some((ref) => ref?.current === harness.current.snapshot)).toBe(true);
      } finally {
        categorySpy.mockRestore();
      }
    } finally {
      harness.unmount();
      dbSpy.mockRestore();
    }
  });
});
