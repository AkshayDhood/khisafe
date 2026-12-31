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
import {
  countPendingTransactions,
  listPendingTransactions,
} from '../database/repositories/smsReview';
import {
  getAccountBalancesAndDues,
  getCategoryExpenseTotals,
  getCategoryIncomeTotals,
  getIncomeExpenseTotals,
  getMonthlyIncomeExpenseTotals,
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
  addDays,
  addMonths,
  addYears,
  endOfMonth,
  endOfYear,
  parseLocalDate,
  startOfMonth,
  startOfYear,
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
};

export type ReportsMonthlyPoint = {
  label: string;
  start: string;
  end: string;
  incomePaise: number;
  expensePaise: number;
  netPaise: number;
};

export type ReportsData = {
  reportTotals: IncomeExpenseSummary;
  previousTotals: IncomeExpenseSummary;
  comparisonLabel: string;
  categories: [string, number][];
  incomeCategories: [string, number][];
  methods: [string, number][];
  trend: { label: string; amount: number }[];
  monthlySeries: ReportsMonthlyPoint[];
  lentAndBorrowed: { lentPaise: number; borrowedPaise: number };
  dues: number;
  budgetMonth: string;
  budgets: MonthlyBudget[];
  overallMonthlyBudgetPaise: number | null;
  recurring: RecurringTransaction[];
  categoryTotalsForBudgetMonth: Map<string, number>;
  budgetMonthExpensePaise: number;
};

export type LoansData = {
  currentDate: string;
  loans: Loan[];
  repayments: LoanRepayment[];
  loanActivities: LoanActivity[];
  emiSchedules: LoanEmiSchedule[];
  emiEntries: LoanEmiEntry[];
  lentAndBorrowed: { lentPaise: number; borrowedPaise: number };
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

export function loadPendingTransactionsShared(db: DbClient) {
  return shareDashboardRead(db, 'pending-transactions', () => listPendingTransactions(db));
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
  };

  return {
    homeData,
    recentCache: {
      items: recent20,
      hasMoreInDb,
      currentDate,
    },
  };
}

function calendarDaysInclusive(start: string, end: string): number {
  const s = parseLocalDate(start);
  const e = parseLocalDate(end);
  const utcStart = Date.UTC(s.getFullYear(), s.getMonth(), s.getDate());
  const utcEnd = Date.UTC(e.getFullYear(), e.getMonth(), e.getDate());
  return Math.max(1, Math.round((utcEnd - utcStart) / 86_400_000) + 1);
}

function clampDayInMonth(year: number, monthIndex: number, day: number): string {
  const lastDay = new Date(year, monthIndex + 1, 0).getDate();
  const clamped = Math.min(day, lastDay);
  return toLocalDateString(new Date(year, monthIndex, clamped));
}

function computePreviousRange(
  range: DateRange,
  currentDate: string,
): { previousRange: DateRange; comparisonLabel: string; effectiveCurrentRange: DateRange } {
  const isCurrentMonthRange =
    range.start === startOfMonth(currentDate) && range.end === endOfMonth(currentDate);
  if (isCurrentMonthRange) {
    const todayDate = parseLocalDate(currentDate);
    const prevMonthStart = startOfMonth(addMonths(range.start, -1));
    const prevDate = parseLocalDate(prevMonthStart);
    const prevEnd = clampDayInMonth(
      prevDate.getFullYear(),
      prevDate.getMonth(),
      todayDate.getDate(),
    );
    return {
      effectiveCurrentRange: { start: range.start, end: currentDate },
      previousRange: { start: prevMonthStart, end: prevEnd },
      comparisonLabel: 'vs prev MTD',
    };
  }

  const isFullCalendarMonth =
    range.start === startOfMonth(range.start) && range.end === endOfMonth(range.start);
  if (isFullCalendarMonth) {
    const prevStart = startOfMonth(addMonths(range.start, -1));
    return {
      effectiveCurrentRange: range,
      previousRange: { start: prevStart, end: endOfMonth(prevStart) },
      comparisonLabel: 'vs prev month',
    };
  }

  const isFullCalendarYear =
    range.start === startOfYear(range.start) && range.end === endOfYear(range.start);
  if (isFullCalendarYear) {
    const prevStart = startOfYear(addYears(range.start, -1));
    return {
      effectiveCurrentRange: range,
      previousRange: { start: prevStart, end: endOfYear(prevStart) },
      comparisonLabel: 'vs last year',
    };
  }

  const spanDays = calendarDaysInclusive(range.start, range.end);
  const prevEnd = addDays(range.start, -1);
  const prevStart = addDays(prevEnd, -(spanDays - 1));
  return {
    effectiveCurrentRange: range,
    previousRange: { start: prevStart, end: prevEnd },
    comparisonLabel: 'vs prior period',
  };
}

export async function loadReportsDataFromDb(
  range: DateRange,
  currentDate: string,
): Promise<ReportsData> {
  const db = await getDatabase();
  const budgetMonth =
    range.end >= startOfMonth(currentDate) && range.start <= endOfMonth(currentDate)
      ? yearMonthOf(currentDate)
      : yearMonthOf(range.end);
  const budgetMonthStart = startOfMonth(`${budgetMonth}-01`);
  const budgetMonthEnd = endOfMonth(budgetMonthStart);
  const { previousRange, comparisonLabel, effectiveCurrentRange } = computePreviousRange(
    range,
    currentDate,
  );

  const months = Array.from({ length: 6 }, (_, index) => {
    const monthStart = addMonths(startOfMonth(currentDate), index - 5);
    const monthEnd = endOfMonth(monthStart);
    return {
      yearMonth: yearMonthOf(monthStart),
      start: monthStart,
      end: monthEnd,
      label: new Intl.DateTimeFormat('en-IN', { month: 'short' }).format(
        parseLocalDate(monthStart),
      ),
    };
  });

  const canReuseCategoryTotalsForBudgetMonth =
    range.start === budgetMonthStart && range.end === budgetMonthEnd;
  const canReuseReportTotalsForBudgetMonth =
    effectiveCurrentRange.start === budgetMonthStart &&
    effectiveCurrentRange.end === budgetMonthEnd;

  const [
    reportTotals,
    previousTotals,
    categoryMap,
    incomeCategoryMap,
    methodMap,
    monthlyTotalsMap,
    loans,
    repayments,
    accounts,
    budgets,
    overallMonthlyBudgetPaise,
    recurring,
    separateCategoryTotalsForBudgetMonth,
    separateBudgetMonthTotals,
  ] = await Promise.all([
    getIncomeExpenseTotals(db, effectiveCurrentRange.start, effectiveCurrentRange.end),
    getIncomeExpenseTotals(db, previousRange.start, previousRange.end),
    getCategoryExpenseTotals(db, range.start, range.end),
    getCategoryIncomeTotals(db, range.start, range.end),
    getPaymentMethodBreakdown(db, range.start, range.end),
    getMonthlyIncomeExpenseTotals(db, months[0]!.start, months[5]!.end),
    listLoans(db),
    listRepayments(db),
    listAccounts(db, false),
    listBudgets(db, budgetMonth),
    getOverallMonthlyBudget(db, budgetMonth),
    listRecurring(db),
    canReuseCategoryTotalsForBudgetMonth
      ? Promise.resolve(null)
      : getCategoryExpenseTotals(db, budgetMonthStart, budgetMonthEnd),
    canReuseReportTotalsForBudgetMonth
      ? Promise.resolve(null)
      : getIncomeExpenseTotals(db, budgetMonthStart, budgetMonthEnd),
  ]);

  const categoryTotalsForBudgetMonth = separateCategoryTotalsForBudgetMonth ?? categoryMap;
  const budgetMonthTotals = separateBudgetMonthTotals ?? reportTotals;
  const categories = [...categoryMap.entries()].sort((a, b) => b[1] - a[1]);
  const incomeCategories = [...incomeCategoryMap.entries()].sort((a, b) => b[1] - a[1]);
  const methods = [...methodMap.entries()].sort((a, b) => b[1] - a[1]);
  const monthlySeries: ReportsMonthlyPoint[] = months.map((m) => {
    const summary = monthlyTotalsMap.get(m.yearMonth);
    return {
      label: m.label,
      start: m.start,
      end: m.end,
      incomePaise: summary?.incomePaise ?? 0,
      expensePaise: summary?.expensePaise ?? 0,
      netPaise: summary?.netPaise ?? 0,
    };
  });
  const trend = monthlySeries.map((m) => ({
    label: m.label,
    amount: m.expensePaise,
  }));
  const lentAndBorrowed = loanTotals(loans, repayments);
  const { dues } = await getAccountBalancesAndDues(
    db,
    accounts.filter((account) => account.type === 'credit_card'),
  );

  return {
    reportTotals,
    previousTotals,
    comparisonLabel,
    categories,
    incomeCategories,
    methods,
    trend,
    monthlySeries,
    lentAndBorrowed,
    dues,
    budgetMonth,
    budgets,
    overallMonthlyBudgetPaise,
    recurring,
    categoryTotalsForBudgetMonth,
    budgetMonthExpensePaise: budgetMonthTotals.expensePaise,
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

  return {
    currentDate,
    loans,
    repayments,
    loanActivities: activities,
    emiSchedules,
    emiEntries,
    lentAndBorrowed,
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
