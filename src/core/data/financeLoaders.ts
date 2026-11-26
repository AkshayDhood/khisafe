import { getDatabase } from '../database/connection/expoClient';
import { listAccounts } from '../database/repositories/accounts';
import { getOverallMonthlyBudget, listBudgets } from '../database/repositories/budgets';
import {
  generateDueMutualFundPending,
  generateDueRecurringDepositPending,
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
import { listLoans, listRepayments } from '../database/repositories/loans';
import { listRecurring } from '../database/repositories/recurring';
import { countPendingSmsTransactions } from '../database/repositories/smsReview';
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
  pendingSmsCount: number;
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
  loans: Loan[];
  repayments: LoanRepayment[];
  loanTransactions: LedgerTransaction[];
  lentAndBorrowed: { lentPaise: number; borrowedPaise: number };
  loanDirectionMap: ReadonlyMap<string, 'lent' | 'borrowed' | 'settled'>;
};

export type InvestmentsData = {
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
    accounts,
    loans,
    repayments,
    budgets,
    overallMonthlyBudgetPaise,
    recurring,
    totalsSummary,
    dailyTotalsSummary,
    categoryTotals,
    recentRows,
    pendingSmsCount,
  ] = await Promise.all([
    listAccounts(db),
    listLoans(db),
    listRepayments(db),
    listBudgets(db),
    getOverallMonthlyBudget(db, currentMonth),
    listRecurring(db),
    getIncomeExpenseTotals(db, monthStart, monthEnd),
    getIncomeExpenseTotals(db, currentDate, currentDate),
    getCategoryExpenseTotals(db, monthStart, monthEnd),
    listTransactions(db, {
      endDate: currentDate,
      limit: RECENT_TRANSACTIONS_CACHE_LIMIT + 1,
      sort: 'newest',
    }),
    countPendingSmsTransactions(db),
  ]);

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
    pendingSmsCount,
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

export async function loadRecentTransactionsCacheFromDb(
  currentDate = toLocalDateString(),
): Promise<RecentTransactionsCache> {
  const db = await getDatabase();
  const [recentRows, loans] = await Promise.all([
    listTransactions(db, {
      endDate: currentDate,
      limit: RECENT_TRANSACTIONS_CACHE_LIMIT + 1,
      sort: 'newest',
    }),
    db.all<{ id: string; direction: 'lent' | 'borrowed' | 'settled' }>(
      'SELECT id, direction FROM loans',
    ),
  ]);
  return {
    items: recentRows.slice(0, RECENT_TRANSACTIONS_CACHE_LIMIT),
    hasMoreInDb: recentRows.length > RECENT_TRANSACTIONS_CACHE_LIMIT,
    loanDirectionMap: new Map(loans.map((loan) => [loan.id, loan.direction])),
    currentDate,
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
  const [loans, repayments, allLoanTxs] = await Promise.all([
    listLoans(db),
    listRepayments(db),
    listTransactions(db, {
      types: ['loan_given', 'loan_received'],
    }),
  ]);

  const loanTransactions = allLoanTxs.filter((tx) => tx.loanId);
  const lentAndBorrowed = loanTotals(loans, repayments);
  const loanDirectionMap = new Map(loans.map((loan) => [loan.id, loan.direction]));

  return {
    loans,
    repayments,
    loanTransactions,
    lentAndBorrowed,
    loanDirectionMap,
  };
}

export async function loadInvestmentsDataFromDb(): Promise<InvestmentsData> {
  const db = await getDatabase();
  const today = toLocalDateString();

  await generateDueRecurringDepositPending(db, today);
  await generateDueMutualFundPending(db, today);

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
