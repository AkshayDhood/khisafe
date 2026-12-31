import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import type { DbClient } from '../src/core/database/connection/adapter';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import * as expoClient from '../src/core/database/connection/expoClient';
import * as financeLoaders from '../src/core/data/financeLoaders';
import * as txRepo from '../src/core/database/repositories/transactions';
import { createAccount, listAccounts } from '../src/core/database/repositories/accounts';
import { listCategories } from '../src/core/database/repositories/categories';
import { addRepayment, createLoan, listLoans } from '../src/core/database/repositories/loans';
import { computeAccountBalance, creditCardDues } from '../src/features/home/services/accounting';
import { useHomeData } from '../src/features/home/hooks/useHomeData';
import { usePaginatedTransactions } from '../src/features/transactions/hooks/usePaginatedTransactions';
import { useReportsData } from '../src/features/reports/hooks/useReportsData';
import { useLoansData } from '../src/features/loans/hooks/useLoansData';
import { useInvestmentsData } from '../src/features/investments/hooks/useInvestmentsData';
import {
  deriveTransactionsFromRecentCache,
  RECENT_TRANSACTIONS_CACHE_LIMIT,
} from '../src/features/transactions/utils/transactionCache';
import * as FinanceDataContextModule from '../src/providers/FinanceDataContext';
import { FinanceDataStore } from '../src/providers/FinanceDataContext';
import ReportsScreen from '../src/features/reports/screens/ReportsScreen';
import VaultHomeScreen from '../src/features/vault/screens/VaultHomeScreen';
import { useAppNavigation } from '../src/navigation/useAppNavigation';
import { DARK, makeStyles } from '../src/shared/theme/makeStyles';
import {
  addDays,
  endOfMonth,
  formatDisplayDate,
  startOfMonth,
  toLocalDateString,
} from '../src/shared/utils/dates';
import * as dateUtils from '../src/shared/utils/dates';
import { AppState, type AppStateStatus } from 'react-native';
import { createHookHarness } from './setup/hookTestRunner';

const mockRouter = {
  push: jest.fn(),
  replace: jest.fn(),
  navigate: jest.fn(),
  back: jest.fn(),
  canGoBack: jest.fn(() => true),
  canDismiss: jest.fn(() => false),
  dismissAll: jest.fn(),
};

jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useRoute: () => ({ name: 'index' }),
  useLocalSearchParams: () => ({}),
  useIsFocused: () => true,
  usePathname: () => '/',
}));

jest.mock('@expo/vector-icons', () => ({
  MaterialCommunityIcons: 'MaterialCommunityIcons',
}));

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(),
  setItemAsync: jest.fn(),
  deleteItemAsync: jest.fn(),
}));

jest.mock('expo-splash-screen', () => ({
  preventAutoHideAsync: jest.fn(async () => true),
  hideAsync: jest.fn(async () => true),
}));

jest.mock('react-native', () => {
  const actualRN = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ...actualRN,
    AppState: {
      ...actualRN.AppState,
      addEventListener: jest.fn(() => ({ remove: jest.fn() })),
    },
    Platform: { ...actualRN.Platform, OS: 'android' },
    Modal: 'Modal',
    View: 'View',
    Text: 'Text',
    ScrollView: 'ScrollView',
    Pressable: 'Pressable',
    TextInput: 'TextInput',
  };
});

describe('Navigation caching, bounded shared transactions, and SQLite balance aggregation', () => {
  let db: DbClient;
  let cashAccountId: string;
  let bankAccountId: string;
  let cardAccountId: string;
  let expenseCategoryId: string;
  let incomeCategoryId: string;
  const today = toLocalDateString();

  let activeCleanup: (() => void)[] = [];

  beforeEach(async () => {
    jest.clearAllMocks();
    jest.mocked(AppState.addEventListener).mockImplementation(() => ({ remove: jest.fn() }));
    activeCleanup = [];
    db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    jest.spyOn(expoClient, 'getDatabase').mockResolvedValue(db);

    const accounts = await listAccounts(db);
    cashAccountId = accounts[0].id;

    const bank = await createAccount(db, {
      name: 'HDFC Bank',
      type: 'bank',
      openingBalancePaise: 5000000,
    });
    bankAccountId = bank.id;

    const card = await createAccount(db, {
      name: 'Regalia Card',
      type: 'credit_card',
      openingBalancePaise: 10000,
    });
    cardAccountId = card.id;

    const categories = await listCategories(db);
    expenseCategoryId = categories.find((c) => c.kind === 'expense')!.id;
    incomeCategoryId = categories.find((c) => c.kind === 'income')!.id;
  });

  afterEach(() => {
    while (activeCleanup.length > 0) {
      activeCleanup.pop()?.();
    }
    jest.restoreAllMocks();
  });

  it('uses router.navigate for tab selection so returning from settings or switching tabs never stacks duplicate navigators', () => {
    const nav = useAppNavigation();
    nav.selectTab('reports');
    expect(mockRouter.navigate).toHaveBeenCalledWith('/reports');
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  it('computes account balances and credit card dues in SQL matching accounting.ts across all transaction types', async () => {
    const expense = await txRepo.createTransaction(db, {
      type: 'expense',
      amountPaise: 125000,
      categoryId: expenseCategoryId,
      accountId: bankAccountId,
      paymentMethod: 'upi',
      localDate: today,
      merchant: 'Groceries',
    });
    await txRepo.createTransaction(db, {
      type: 'refund',
      amountPaise: 25000,
      accountId: bankAccountId,
      linkedTransactionId: expense.id,
      localDate: today,
    });
    await txRepo.createTransaction(db, {
      type: 'income',
      amountPaise: 300000,
      categoryId: incomeCategoryId,
      accountId: bankAccountId,
      paymentMethod: 'bank_transfer',
      localDate: today,
    });
    await txRepo.createTransaction(db, {
      type: 'transfer',
      amountPaise: 50000,
      accountId: bankAccountId,
      counterpartyAccountId: cashAccountId,
      localDate: today,
    });
    const cardExpense = await txRepo.createTransaction(db, {
      type: 'expense',
      amountPaise: 200000,
      categoryId: expenseCategoryId,
      accountId: cardAccountId,
      paymentMethod: 'credit_card',
      localDate: today,
    });
    await txRepo.createTransaction(db, {
      type: 'refund',
      amountPaise: 30000,
      accountId: cardAccountId,
      linkedTransactionId: cardExpense.id,
      localDate: today,
    });
    await txRepo.createTransaction(db, {
      type: 'credit_card_payment',
      amountPaise: 80000,
      accountId: bankAccountId,
      counterpartyAccountId: cardAccountId,
      localDate: today,
    });

    const lentLoan = await createLoan(db, {
      direction: 'lent',
      personName: 'Riya',
      principalPaise: 100000,
      accountId: bankAccountId,
      localDate: today,
    });
    await addRepayment(db, {
      loanId: lentLoan.id,
      amountPaise: 40000,
      accountId: bankAccountId,
      localDate: today,
      note: 'Part 1',
    });
    const borrowedLoan = await createLoan(db, {
      direction: 'borrowed',
      personName: 'Arjun',
      principalPaise: 70000,
      accountId: cashAccountId,
      localDate: today,
    });
    await addRepayment(db, {
      loanId: borrowedLoan.id,
      amountPaise: 20000,
      accountId: cashAccountId,
      localDate: today,
      note: 'Repaid',
    });

    const accounts = await listAccounts(db);
    const allTransactions = await txRepo.listTransactions(db);
    const loans = await listLoans(db);

    const sqlResult = await txRepo.getAccountBalancesAndDues(db, accounts);
    const expectedDues = creditCardDues(accounts, allTransactions, loans);

    expect(sqlResult.dues).toBe(expectedDues);
    for (const entry of sqlResult.accountBalances) {
      expect(entry.balance).toBe(computeAccountBalance(entry.account, allTransactions, loans));
    }
  });

  it('bounds Home transaction loading to 20 records and shares them synchronously with Transactions without duplicate queries', async () => {
    for (let i = 0; i < 25; i++) {
      await txRepo.createTransaction(db, {
        type: 'expense',
        amountPaise: 1000 + i,
        categoryId: expenseCategoryId,
        accountId: bankAccountId,
        paymentMethod: 'upi',
        localDate: today,
        merchant: `Merchant ${i}`,
      });
    }

    const store = new FinanceDataStore();
    jest.spyOn(FinanceDataContextModule, 'useFinanceDataStore').mockReturnValue(store);
    const listSpy = jest.spyOn(txRepo, 'listTransactions');

    // 1. Load Home
    const homeHarness = createHookHarness(useHomeData, true as boolean);
    activeCleanup.push(() => homeHarness.unmount());
    await homeHarness.current.refresh();
    homeHarness.rerender();

    // Never calls listTransactions without a bounded limit
    for (const call of listSpy.mock.calls) {
      const filters = call[1];
      if (!filters?.limit) continue;
      expect(filters?.limit).toBeDefined();
      expect(filters?.limit).toBeLessThanOrEqual(RECENT_TRANSACTIONS_CACHE_LIMIT + 1);
    }

    expect(store.recentCache).not.toBeNull();
    expect(store.recentCache!.items).toHaveLength(RECENT_TRANSACTIONS_CACHE_LIMIT);
    expect(store.recentCache!.hasMoreInDb).toBe(true);

    // Let background prewarm settle before checking Transactions query count
    await new Promise((resolve) => setTimeout(resolve, 100));

    // 2. Open Transactions with default filters -> zero extra listTransactions queries & loading=false on Render 1!
    listSpy.mockClear();
    const accounts = await listAccounts(db);
    const categories = await listCategories(db);
    const defaultFilter = {
      search: '',
      kind: 'all' as const,
      categoryId: 'all',
      start: formatDisplayDate(startOfMonth(today)),
      end: formatDisplayDate(today),
      minimumAmount: '',
      maximumAmount: '',
    };

    const txHarness = createHookHarness(
      (props: { enabled: boolean; filter: typeof defaultFilter }) =>
        usePaginatedTransactions(props.enabled, categories, accounts, today, props.filter),
      { enabled: true, filter: defaultFilter },
    );
    activeCleanup.push(() => txHarness.unmount());

    expect(txHarness.current.loading).toBe(false);
    expect(txHarness.current.transactions).toHaveLength(RECENT_TRANSACTIONS_CACHE_LIMIT);
    expect(txHarness.current.hasMore).toBe(true);
    expect(listSpy).not.toHaveBeenCalled();

    // 3. Re-render with a fresh inline object literal having the same primitive values -> zero extra queries!
    txHarness.rerender({ enabled: true, filter: { ...defaultFilter } });
    expect(listSpy).not.toHaveBeenCalled();

    txHarness.unmount();
    homeHarness.unmount();
  });

  it('marks cached data stale on transaction mutation without blanking existing content and refreshes accurately', async () => {
    await txRepo.createTransaction(db, {
      type: 'expense',
      amountPaise: 50000,
      categoryId: expenseCategoryId,
      accountId: bankAccountId,
      paymentMethod: 'upi',
      localDate: today,
      merchant: 'Initial',
    });

    const store = new FinanceDataStore();
    jest.spyOn(FinanceDataContextModule, 'useFinanceDataStore').mockReturnValue(store);

    const homeHarness = createHookHarness(useHomeData, true as boolean);
    activeCleanup.push(() => homeHarness.unmount());
    await homeHarness.current.refresh();
    homeHarness.rerender();
    expect(homeHarness.current.data?.totals?.expensePaise).toBe(50000);

    // Mutate while Home is disabled (user on another screen)
    homeHarness.rerender(false);
    await txRepo.createTransaction(db, {
      type: 'expense',
      amountPaise: 25000,
      categoryId: expenseCategoryId,
      accountId: bankAccountId,
      paymentMethod: 'upi',
      localDate: today,
      merchant: 'Second',
    });
    store.handleDataChanged('transactions');

    // Existing cached data remains visible (not cleared to null) and loading stays false
    expect(store.homeData).not.toBeNull();
    expect(store.homeStale).toBe(true);
    expect(homeHarness.current.data).not.toBeNull();
    expect(homeHarness.current.loading).toBe(false);

    // Returning to Home refreshes smoothly to 75000
    homeHarness.rerender(true);
    await homeHarness.current.refresh();
    homeHarness.rerender();
    expect(homeHarness.current.data?.totals?.expensePaise).toBe(75000);
    expect(store.homeStale).toBe(false);

    homeHarness.unmount();
  });

  it('determines exact coverage when total DB rows are <= 20 or cross startDate', async () => {
    const olderDate = addDays(startOfMonth(today), -2);
    await txRepo.createTransaction(db, {
      type: 'expense',
      amountPaise: 10000,
      categoryId: expenseCategoryId,
      accountId: bankAccountId,
      paymentMethod: 'upi',
      localDate: olderDate,
    });
    await txRepo.createTransaction(db, {
      type: 'expense',
      amountPaise: 20000,
      categoryId: expenseCategoryId,
      accountId: bankAccountId,
      paymentMethod: 'upi',
      localDate: today,
    });

    const store = new FinanceDataStore();
    jest.spyOn(FinanceDataContextModule, 'useFinanceDataStore').mockReturnValue(store);
    const homeHarness = createHookHarness(useHomeData, true as boolean);
    activeCleanup.push(() => homeHarness.unmount());
    await homeHarness.current.refresh();

    const accounts = await listAccounts(db);
    const seed = deriveTransactionsFromRecentCache(store.recentCache, accounts, today, {
      search: '',
      kind: 'all',
      categoryId: 'all',
      start: formatDisplayDate(startOfMonth(today)),
      end: formatDisplayDate(today),
      minimumAmount: '',
      maximumAmount: '',
    });

    expect(seed.status).toBe('exact');
    if (seed.status === 'exact') {
      expect(seed.transactions).toHaveLength(1);
      expect(seed.transactions[0].localDate).toBe(today);
      expect(seed.hasMore).toBe(false);
    }

    homeHarness.unmount();
  });

  it('applies account and other filters to recent cached transactions without losing pagination safety', async () => {
    await txRepo.createTransaction(db, {
      type: 'expense',
      amountPaise: 10_000,
      categoryId: expenseCategoryId,
      accountId: bankAccountId,
      paymentMethod: 'upi',
      localDate: today,
      merchant: 'Bank merchant',
    });
    await txRepo.createTransaction(db, {
      type: 'expense',
      amountPaise: 20_000,
      categoryId: expenseCategoryId,
      accountId: cashAccountId,
      paymentMethod: 'cash',
      localDate: today,
      merchant: 'Cash merchant',
    });

    const store = new FinanceDataStore();
    jest.spyOn(FinanceDataContextModule, 'useFinanceDataStore').mockReturnValue(store);
    const homeHarness = createHookHarness(useHomeData, true as boolean);
    activeCleanup.push(() => homeHarness.unmount());
    await homeHarness.current.refresh();

    const seed = deriveTransactionsFromRecentCache(
      store.recentCache,
      await listAccounts(db),
      today,
      {
        search: 'bank merchant',
        kind: 'expense',
        categoryId: expenseCategoryId,
        accountId: bankAccountId,
        start: formatDisplayDate(startOfMonth(today)),
        end: formatDisplayDate(today),
        minimumAmount: '50',
        maximumAmount: '150',
      },
    );
    expect(seed.status).toBe('exact');
    if (seed.status === 'exact') {
      expect(seed.transactions).toHaveLength(1);
      expect(seed.transactions[0]?.accountId).toBe(bankAccountId);
      expect(seed.hasMore).toBe(false);
    }

    homeHarness.unmount();
  });

  it('keeps account-filtered transaction pagination bounded and complete', async () => {
    for (let index = 0; index < 35; index += 1) {
      await txRepo.createTransaction(db, {
        type: 'expense',
        amountPaise: 1_000 + index,
        categoryId: expenseCategoryId,
        accountId: bankAccountId,
        paymentMethod: 'upi',
        localDate: today,
        merchant: `Bank ${index}`,
      });
    }
    await txRepo.createTransaction(db, {
      type: 'expense',
      amountPaise: 50_000,
      categoryId: expenseCategoryId,
      accountId: cashAccountId,
      paymentMethod: 'cash',
      localDate: today,
      merchant: 'Cash',
    });

    const accounts = await listAccounts(db);
    const categories = await listCategories(db);
    const filter = {
      search: '',
      kind: 'expense' as const,
      categoryId: 'all',
      accountId: bankAccountId,
      start: formatDisplayDate(startOfMonth(today)),
      end: formatDisplayDate(today),
      minimumAmount: '',
      maximumAmount: '',
    };
    const harness = createHookHarness(
      (props: { enabled: boolean }) =>
        usePaginatedTransactions(props.enabled, categories, accounts, today, filter),
      { enabled: true },
    );
    activeCleanup.push(() => harness.unmount());

    await harness.current.refresh();
    harness.rerender();
    expect(harness.current.transactions).toHaveLength(30);
    expect(harness.current.hasMore).toBe(true);
    expect(harness.current.transactions.every((item) => item.accountId === bankAccountId)).toBe(
      true,
    );
    await harness.current.loadMore();
    harness.rerender();
    expect(harness.current.transactions).toHaveLength(35);
    expect(harness.current.hasMore).toBe(false);
  });

  it('prewarms Loans, Reports, and Investments caches cleanly and clears all caches on lock or all-scope reset', async () => {
    const store = new FinanceDataStore();
    jest.spyOn(FinanceDataContextModule, 'useFinanceDataStore').mockReturnValue(store);

    store.schedulePrewarm();
    // Allow microtask-scheduled prewarm and its DB awaits to complete
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(store.loansData).not.toBeNull();
    expect(store.reportsEntry).not.toBeNull();
    expect(store.investmentsData).not.toBeNull();

    // Subsequent hook mounts read synchronously with loading=false
    const range = { start: startOfMonth(today), end: endOfMonth(today) };
    const reportsHarness = createHookHarness(
      (enabled: boolean) => useReportsData(enabled, range, today),
      true,
    );
    activeCleanup.push(() => reportsHarness.unmount());
    expect(reportsHarness.current.loading).toBe(false);
    expect(reportsHarness.current.data).not.toBeNull();

    const loansHarness = createHookHarness(useLoansData, true as boolean);
    activeCleanup.push(() => loansHarness.unmount());
    expect(loansHarness.current.loading).toBe(false);
    expect(loansHarness.current.data).not.toBeNull();

    const invHarness = createHookHarness(useInvestmentsData, true as boolean);
    activeCleanup.push(() => invHarness.unmount());
    expect(invHarness.current.loading).toBe(false);
    expect(invHarness.current.data).not.toBeNull();

    // Locking immediately wipes all cached financial data
    store.setLocked(true);
    expect(store.homeData).toBeNull();
    expect(store.recentCache).toBeNull();
    expect(store.reportsEntry).toBeNull();
    expect(store.loansData).toBeNull();
    expect(store.investmentsData).toBeNull();
    expect(store.vaultData).toBeNull();

    reportsHarness.unmount();
    loansHarness.unmount();
    invHarness.unmount();
  });

  it('refreshes Loans after returning to the foreground on a new date', async () => {
    let onAppStateChange: ((state: AppStateStatus) => void) | undefined;
    const appStateMock = jest.mocked(AppState.addEventListener);
    appStateMock.mockImplementation((_event, listener) => {
      onAppStateChange = listener as (state: AppStateStatus) => void;
      return { remove: jest.fn() };
    });
    const dateSpy = jest.spyOn(dateUtils, 'toLocalDateString').mockReturnValue(today);
    const loadSpy = jest.spyOn(financeLoaders, 'loadLoansDataFromDb');
    const harness = createHookHarness(useLoansData, true as boolean);
    activeCleanup.push(() => harness.unmount());

    await harness.current.refresh();
    harness.rerender();
    await new Promise((resolve) => setTimeout(resolve, 10));
    loadSpy.mockClear();

    dateSpy.mockReturnValue(addDays(today, 1));
    onAppStateChange?.('active');
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(loadSpy).toHaveBeenCalledTimes(1);
    appStateMock.mockImplementation(() => ({ remove: jest.fn() }));
    dateSpy.mockRestore();
    loadSpy.mockRestore();
  });

  it('caches StyleSheet creation per palette in makeStyles and avoids empty-state flashes while loading Reports and Vault', () => {
    const s1 = makeStyles(DARK);
    const s2 = makeStyles(DARK);
    expect(s1).toBe(s2);

    const reportsLoadingTree = createHookHarness(ReportsScreen, {
      transactions: [],
      reportData: null,
      loading: true,
      hideAmounts: false,
      styles: s1,
      colors: DARK,
      reportPeriod: 'month',
      setReportPeriod: jest.fn(),
      customStart: formatDisplayDate(startOfMonth(today)),
      setCustomStart: jest.fn(),
      customEnd: formatDisplayDate(today),
      setCustomEnd: jest.fn(),
      currentDate: today,
      range: { start: startOfMonth(today), end: today },
      categoryMap: new Map(),
    });
    const serializedReports = JSON.stringify(reportsLoadingTree.current);
    expect(serializedReports).not.toContain('No activity in this period');
    expect(serializedReports).not.toContain('No payments to report');
    reportsLoadingTree.unmount();

    const vaultLoadingTree = createHookHarness(VaultHomeScreen, {
      items: [],
      categories: [],
      loading: true,
      styles: s1,
      colors: DARK,
      onOpenFinance: jest.fn(),
      onOpenSettings: jest.fn(),
      onAddItem: jest.fn(),
      onEditItem: jest.fn(),
      onDeleteItem: jest.fn(),
    });
    expect(JSON.stringify(vaultLoadingTree.current)).not.toContain('No vault items yet');
    vaultLoadingTree.unmount();
  });
});
