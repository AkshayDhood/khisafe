import { useCallback, useEffect, useRef, useState } from 'react';
import { getDatabase } from '../../../core/database/connection/expoClient';
import { onDataChanged } from '../../../core/database/initialization/notify';
import { listAccounts } from '../../../core/database/repositories/accounts';
import { getOverallMonthlyBudget, listBudgets } from '../../../core/database/repositories/budgets';
import { listLoans, listRepayments } from '../../../core/database/repositories/loans';
import { listRecurring } from '../../../core/database/repositories/recurring';
import { countPendingSmsTransactions } from '../../../core/database/repositories/smsReview';
import {
  getCategoryExpenseTotals,
  getIncomeExpenseTotals,
  listTransactions,
} from '../../../core/database/repositories/transactions';
import { computeAccountBalance, loanTotals } from '../services/accounting';
import {
  endOfMonth,
  startOfMonth,
  toLocalDateString,
  yearMonthOf,
} from '../../../shared/utils/dates';
import type {
  Account,
  DateRange,
  IncomeExpenseTotals,
  LedgerTransaction,
  MonthlyBudget,
  RecurringTransaction,
} from '../../../shared/types/domain';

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

export function useHomeData(enabled: boolean) {
  const [data, setData] = useState<HomeData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const versionRef = useRef(0);
  const staleRef = useRef(true);
  const dataRef = useRef<HomeData | null>(null);
  const enabledRef = useRef(enabled);

  useEffect(() => {
    enabledRef.current = enabled;
  }, [enabled]);

  const fetchHomeData = useCallback(async (force = false) => {
    if (!enabledRef.current && !force) return;
    const currentVersion = ++versionRef.current;
    if (dataRef.current === null) {
      setLoading(true);
    }
    try {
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
        recentTransactions,
        pendingSmsCount,
        allTransactions,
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
        listTransactions(db, { limit: 10, sort: 'newest' }),
        countPendingSmsTransactions(db),
        listTransactions(db),
      ]);

      if (currentVersion !== versionRef.current) return;

      const cardDuesRows = await db.all<{ id: string; opening_balance_paise: number }>(
        `SELECT id, opening_balance_paise FROM accounts WHERE type = 'credit_card' AND is_archived = 0`,
      );

      let dues = 0;
      for (const card of cardDuesRows) {
        const netMovementRow = await db.get<{ due: number }>(
          `SELECT
             COALESCE(SUM(
               CASE
                 WHEN type = 'expense' AND account_id = ? THEN amount_paise
                 WHEN type = 'refund' AND account_id = ? THEN -amount_paise
                 WHEN type = 'credit_card_payment' AND counterparty_account_id = ? THEN -amount_paise
                 WHEN type = 'transfer' AND account_id = ? THEN amount_paise
                 WHEN type = 'transfer' AND counterparty_account_id = ? THEN -amount_paise
                 ELSE 0
               END
             ), 0) AS due
           FROM transactions
           WHERE account_id = ? OR counterparty_account_id = ?`,
          [card.id, card.id, card.id, card.id, card.id, card.id, card.id],
        );
        const cardTotal = Math.max(0, card.opening_balance_paise + (netMovementRow?.due ?? 0));
        dues += cardTotal;
      }

      const accountBalances = accounts.map((account) => {
        return {
          account,
          balance: computeAccountBalance(account, allTransactions, loans),
        };
      });

      const lentAndBorrowed = loanTotals(loans, repayments);
      const loanDirectionMap = new Map(loans.map((loan) => [loan.id, loan.direction]));

      if (currentVersion !== versionRef.current) return;

      const nextData: HomeData = {
        accountBalances,
        totals: totalsSummary,
        dailyTotals: dailyTotalsSummary,
        dues,
        lentAndBorrowed,
        recentTransactions,
        categoryTotals,
        budgets,
        overallMonthlyBudgetPaise,
        recurring,
        pendingSmsCount,
        monthRange,
        currentDate,
        loanDirectionMap,
      };
      staleRef.current = false;
      dataRef.current = nextData;
      setData(nextData);
      setError(null);
    } catch (cause) {
      if (currentVersion === versionRef.current) {
        setError(cause instanceof Error ? cause.message : 'Could not load dashboard data');
      }
    } finally {
      if (currentVersion === versionRef.current) {
        setLoading(false);
      }
    }
  }, []);

  const fetchHomeDataRef = useRef(fetchHomeData);

  useEffect(() => {
    fetchHomeDataRef.current = fetchHomeData;
  }, [fetchHomeData]);

  useEffect(() => {
    const isDifferentDay = dataRef.current && dataRef.current.currentDate !== toLocalDateString();
    if (enabled && (staleRef.current || dataRef.current === null || isDifferentDay)) {
      void fetchHomeData();
    }
  }, [enabled, fetchHomeData]);

  useEffect(() => {
    const unsubscribe = onDataChanged(async () => {
      staleRef.current = true;
      if (enabledRef.current) {
        await fetchHomeDataRef.current();
      }
    }, ['transactions', 'accounts', 'budgets', 'loans', 'recurring', 'sms', 'all']);

    return () => {
      unsubscribe();
    };
  }, []);

  const clearData = useCallback(() => {
    ++versionRef.current;
    staleRef.current = true;
    dataRef.current = null;
    setData(null);
  }, []);

  return {
    data,
    loading,
    error,
    refresh: () => fetchHomeData(true),
    clearData,
  };
}
