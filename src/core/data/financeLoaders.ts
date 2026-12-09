import { getDatabase } from '../database/connection/expoClient';
import type { DbClient } from '../database/connection/adapter';
import { listAccounts } from '../database/repositories/accounts';
import { getOverallMonthlyBudget, listBudgets } from '../database/repositories/budgets';
import {
  generateDueMutualFundPending,
  generateDueRecurringDepositPending,
  generateDueLoanEmiEntries,
  listFixedDeposits,
  listInvestmentActivities,
  listInvestmentModules,
  listMutualFundPendingEntries,
  listMutualFunds,
  listMutualFundSchedules,
  listMutualFundTransactions,
  listMutualFundValuations,
  listRecurringDepositPending,
  listRecurringDeposits,
  listRecurringDepositTransactions,
} from '../database/repositories';
import {
  isInvestmentPendingSyncNeeded,
  markInvestmentPendingSynced,
} from '../database/repositories/investments';
import { listLoanActivities, listLoans, listRepayments } from '../database/repositories/loans';
import { listLoanEmiEntries, listLoanEmiSchedules } from '../database/repositories/loanEmi';
import { listRecurring } from '../database/repositories/recurring';
import { countPendingTransactions } from '../database/repositories/smsReview';
import {
  getAccountBalancesAndDues,
  getCategoryExpenseTotals,
  getIncomeExpenseTotals,
  getPaymentMethodBreakdown,
  listTransactions,
  type IncomeExpenseSummary,
} from '../database/repositories/transactions';
import { loanTotals } from '../../features/home/services/accounting';
import {
  RECENT_TRANSACTIONS_CACHE_LIMIT,
  type RecentTransactionsCache,
} from '../../features/transactions/utils/transactionCache';
import {
  addMonths,
  endOfMonth,
  parseLocalDate,
  startOfMonth,
  toLocalDateString,
  yearMonthOf,
} from '../../shared/utils/dates';
import type {
  Account,
  DateRange,
  FixedDeposit,
  IncomeExpenseTotals,
  InvestmentActivity,
  InvestmentModuleType,
  LedgerTransaction,
  Loan,
  LoanActivity,
  LoanEmiEntry,
  LoanEmiSchedule,
  LoanRepayment,
  MonthlyBudget,
  MutualFund,
  MutualFundPendingEntry,
  MutualFundRecurringSchedule,
  MutualFundTransaction,
  MutualFundValuation,
  RecurringDeposit,
  RecurringDepositPending,
  RecurringDepositTransaction,
  RecurringTransaction,
} from '../../shared/types/domain';

export type HomeData = {
  accountBalances: { account: Account; balance: number }[];
  totals: IncomeExpenseTotals | null;
  dailyTotals: IncomeExpenseTotals | null;
  dues: number;
  lentAndBorrowed: { lentPaise: number; borrowedPaise: number };
  recentTransactions: LedgerTransaction[];
  categoryTotals: Map<string, number>;
  budgets: MonthlyBudget[];
  overallMonthlyBudgetPaise: number | null;
  recurring: RecurringTransaction[];
  pendingTransactionCount: number;
  monthRange: DateRange;
  currentDate: string;
  loanDirectionMap: ReadonlyMap<string, 'lent' | 'borrowed' | 'settled'>;
};

export type ReportsData = {
  reportTotals: IncomeExpenseSummary;
  categories: [string, number][];
  methods: [string, number][];
  trend: { label: string; amount: number }[];
  lentAndBorrowed: { lentPaise: number; borrowedPaise: number };
  dues: number;
};

export type LoansData = {
  currentDate: string;
  loans: Loan[];
  repayments: LoanRepayment[];
  loanActivities: LoanActivity[];
  emiSchedules: LoanEmiSchedule[];
  emiEntries: LoanEmiEntry[];
  lentAndBorrowed: { lentPaise: number; borrowedPaise: number };
  loanDirectionMap: ReadonlyMap<string, 'lent' | 'borrowed' | 'settled'>;
};

export type InvestmentsData = {
  currentDate: string;
  fixedDeposits: FixedDeposit[];
  recurringDeposits: RecurringDeposit[];
  rdTransactions: RecurringDepositTransaction[];
  rdPending: RecurringDepositPending[];
  mutualFunds: MutualFund[];
  mfTransactions: MutualFundTransaction[];
  mfSchedules: MutualFundRecurringSchedule[];
  mfPending: MutualFundPendingEntry[];
  mfValuations: MutualFundValuation[];
  investmentModules: InvestmentModuleType[];
  investmentActivities: InvestmentActivity[];
};

export type DashboardSharedData = {
  accounts: Account[];
  budgets: MonthlyBudget[];
  overallMonthlyBudgetPaise: number | null;
  recurring: RecurringTransaction[];
};

const pendingDashboardReads = new WeakMap<DbClient, Map<string, Promise<unknown>>>();

function shareDashboardRead<T>(db: DbClient, key: string, read: () => Promise<T>): Promise<T> {
  let reads = pendingDashboardReads.get(db);
  if (!reads) {
    reads = new Map();
    pendingDashboardReads.set(db, reads);
  }
  const existing = reads.get(key) as Promise<T> | undefined;
  if (existing) return existing;

  const pending = read().finally(() => {
    if (reads?.get(key) === pending) reads.delete(key);
  });
  reads.set(key, pending);
  return pending;
}

export async function loadDashboardSharedData(
  db: DbClient,
  currentMonth: string,
): Promise<DashboardSharedData> {
  const [accounts, budgets, overallMonthlyBudgetPaise, recurring] = await Promise.all([
    shareDashboardRead(db, 'accounts', () => listAccounts(db)),
    shareDashboardRead(db, 'budgets', () => listBudgets(db)),
    shareDashboardRead(db, `overall-budget:${currentMonth}`, () =>
      getOverallMonthlyBudget(db, currentMonth),
    ),
    shareDashboardRead(db, 'recurring', () => listRecurring(db)),
  ]);
  return { accounts, budgets, overallMonthlyBudgetPaise, recurring };
}

export async function loadHomeDataFromDb(): Promise<{
  homeData: HomeData;
  recentCache: RecentTransactionsCache;
}> {
  const db = await getDatabase();
  const currentDate = toLocalDateString();
  const currentMonth = yearMonthOf(currentDate);
  const monthStart = startOfMonth(currentDate);
  const monthEnd = endOfMonth(currentDate);
  const monthRange: DateRange = { start: monthStart, end: monthEnd };

  const [
    sharedData,
    loans,
    repayments,
    totalsSummary,
    dailyTotalsSummary,
    categoryTotals,
    recentRows,
    pendingTransactionCount,
  ] = await Promise.all([
    loadDashboardSharedData(db, currentMonth),
    listLoans(db),
    listRepayments(db),
    getIncomeExpenseTotals(db, monthStart, monthEnd),
    getIncomeExpenseTotals(db, currentDate, currentDate),
    getCategoryExpenseTotals(db, monthStart, monthEnd),
    listTransactions(db, {
      endDate: currentDate,
      limit: RECENT_TRANSACTIONS_CACHE_LIMIT + 1,
      sort: 'newest',
    }),
    countPendingTransactions(db),
  ]);
  const { accounts, budgets, overallMonthlyBudgetPaise, recurring } = sharedData;

  const { accountBalances, dues } = await getAccountBalancesAndDues(db, accounts);
  const lentAndBorrowed = loanTotals(loans, repayments);
  const loanDirectionMap = new Map(loans.map((loan) => [loan.id, loan.direction]));

  const recent20 = recentRows.slice(0, RECENT_TRANSACTIONS_CACHE_LIMIT);
  const hasMoreInDb = recentRows.length > RECENT_TRANSACTIONS_CACHE_LIMIT;

  const homeData: HomeData = {
    accountBalances,
    totals: totalsSummary,
    dailyTotals: dailyTotalsSummary,
    dues,
    lentAndBorrowed,
    recentTransactions: recent20.slice(0, 10),
    categoryTotals,
    budgets,
    overallMonthlyBudgetPaise,
    recurring,
    pendingTransactionCount,
    monthRange,
    currentDate,
    loanDirectionMap,
  };

  return {
    homeData,
    recentCache: {
      items: recent20,
      hasMoreInDb,
      loanDirectionMap,
      currentDate,
    },
  };
}

export async function loadReportsDataFromDb(
  range: DateRange,
  currentDate: string,
): Promise<ReportsData> {
  const db = await getDatabase();

  const months = Array.from({ length: 6 }, (_, index) => {
    const monthStart = addMonths(startOfMonth(currentDate), index - 5);
    const monthEnd = endOfMonth(monthStart);
    return {
      start: monthStart,
      end: monthEnd,
      label: new Intl.DateTimeFormat('en-IN', { month: 'short' }).format(
        parseLocalDate(monthStart),
      ),
    };
  });

  const [reportTotals, categoryMap, methodMap, trendSummaries, loans, repayments, accounts] =
    await Promise.all([
      getIncomeExpenseTotals(db, range.start, range.end),
      getCategoryExpenseTotals(db, range.start, range.end),
      getPaymentMethodBreakdown(db, range.start, range.end),
      Promise.all(months.map((m) => getIncomeExpenseTotals(db, m.start, m.end))),
      listLoans(db),
      listRepayments(db),
      listAccounts(db, false),
    ]);

  const categories = [...categoryMap.entries()].sort((a, b) => b[1] - a[1]);
  const methods = [...methodMap.entries()].sort((a, b) => b[1] - a[1]);
  const trend = months.map((m, index) => ({
    label: m.label,
    amount: trendSummaries[index]?.expensePaise ?? 0,
  }));
  const lentAndBorrowed = loanTotals(loans, repayments);
  const { dues } = await getAccountBalancesAndDues(
    db,
    accounts.filter((account) => account.type === 'credit_card'),
  );

  return {
    reportTotals,
    categories,
    methods,
    trend,
    lentAndBorrowed,
    dues,
  };
}

export async function loadLoansDataFromDb(): Promise<LoansData> {
  const db = await getDatabase();
  const currentDate = toLocalDateString();
  await generateDueLoanEmiEntries(db, currentDate);
  const [loans, repayments, activities, emiSchedules, emiEntries] = await Promise.all([
    listLoans(db),
    listRepayments(db),
    listLoanActivities(db),
    listLoanEmiSchedules(db),
    listLoanEmiEntries(db),
  ]);

  const lentAndBorrowed = loanTotals(loans, repayments);
  const loanDirectionMap = new Map(loans.map((loan) => [loan.id, loan.direction]));

  return {
    currentDate,
    loans,
    repayments,
    loanActivities: activities,
    emiSchedules,
    emiEntries,
    lentAndBorrowed,
    loanDirectionMap,
  };
}

async function syncInvestmentPendingData(
  db: Awaited<ReturnType<typeof getDatabase>>,
  currentDate: string,
) {
  if (!isInvestmentPendingSyncNeeded(db, currentDate)) return;
  await generateDueRecurringDepositPending(db, currentDate);
  await generateDueMutualFundPending(db, currentDate);
  markInvestmentPendingSynced(db, currentDate);
}

export async function loadInvestmentPendingDataFromDb(): Promise<{
  currentDate: string;
  rdPending: RecurringDepositPending[];
  mfPending: MutualFundPendingEntry[];
}> {
  const db = await getDatabase();
  const currentDate = toLocalDateString();
  await syncInvestmentPendingData(db, currentDate);
  const [rdPending, mfPending] = await Promise.all([
    listRecurringDepositPending(db),
    listMutualFundPendingEntries(db),
  ]);
  return { currentDate, rdPending, mfPending };
}

export async function loadInvestmentsDataFromDb(): Promise<InvestmentsData> {
  const db = await getDatabase();
  const today = toLocalDateString();

  await syncInvestmentPendingData(db, today);

  const [
    fixedDeposits,
    recurringDeposits,
    rdTransactions,
    rdPending,
    mutualFunds,
    mfTransactions,
    mfSchedules,
    mfPending,
    mfValuations,
    investmentModules,
    investmentActivities,
  ] = await Promise.all([
    listFixedDeposits(db),
    listRecurringDeposits(db),
    listRecurringDepositTransactions(db),
    listRecurringDepositPending(db),
    listMutualFunds(db),
    listMutualFundTransactions(db),
    listMutualFundSchedules(db),
    listMutualFundPendingEntries(db),
    listMutualFundValuations(db),
    listInvestmentModules(db),
    listInvestmentActivities(db),
  ]);

  return {
    currentDate: today,
    fixedDeposits,
    recurringDeposits,
    rdTransactions,
    rdPending,
    mutualFunds,
    mfTransactions,
    mfSchedules,
    mfPending,
    mfValuations,
    investmentModules,
    investmentActivities,
  };
}
