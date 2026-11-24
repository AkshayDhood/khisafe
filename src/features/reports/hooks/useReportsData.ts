import { useCallback, useEffect, useRef, useState } from 'react';
import { getDatabase } from '../../../core/database/connection/expoClient';
import { onDataChanged } from '../../../core/database/initialization/notify';
import {
  getCategoryExpenseTotals,
  getIncomeExpenseTotals,
  getPaymentMethodBreakdown,
  type IncomeExpenseSummary,
} from '../../../core/database/repositories/transactions';
import { listLoans, listRepayments } from '../../../core/database/repositories/loans';
import { loanTotals } from '../../home/services/accounting';
import { addMonths, endOfMonth, parseLocalDate, startOfMonth } from '../../../shared/utils/dates';
import type { DateRange } from '../../../shared/types/domain';

export type ReportsData = {
  reportTotals: IncomeExpenseSummary;
  categories: [string, number][];
  methods: [string, number][];
  trend: { label: string; amount: number }[];
  lentAndBorrowed: { lentPaise: number; borrowedPaise: number };
  dues: number;
};

export function useReportsData(enabled: boolean, range: DateRange, currentDate: string) {
  const [data, setData] = useState<ReportsData | null>(null);
  const [loading, setLoading] = useState(true);
  const versionRef = useRef(0);
  const staleRef = useRef(true);
  const dataRef = useRef<ReportsData | null>(null);
  const lastRangeRef = useRef<string>('');

  const fetchReports = useCallback(async () => {
    if (!enabled) return;
    const currentVersion = ++versionRef.current;
    if (dataRef.current === null) {
      setLoading(true);
    }
    try {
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

      const [reportTotals, categoryMap, methodMap, trendSummaries, loans, repayments, cardRows] =
        await Promise.all([
          getIncomeExpenseTotals(db, range.start, range.end),
          getCategoryExpenseTotals(db, range.start, range.end),
          getPaymentMethodBreakdown(db, range.start, range.end),
          Promise.all(months.map((m) => getIncomeExpenseTotals(db, m.start, m.end))),
          listLoans(db),
          listRepayments(db),
          db.all<{ id: string; opening_balance_paise: number }>(
            `SELECT id, opening_balance_paise FROM accounts WHERE type = 'credit_card' AND is_archived = 0`,
          ),
        ]);

      if (currentVersion !== versionRef.current || !enabled) return;

      const categories = [...categoryMap.entries()].sort((a, b) => b[1] - a[1]);
      const methods = [...methodMap.entries()].sort((a, b) => b[1] - a[1]);
      const trend = months.map((m, index) => ({
        label: m.label,
        amount: trendSummaries[index]?.expensePaise ?? 0,
      }));
      const lentAndBorrowed = loanTotals(loans, repayments);

      let dues = 0;
      for (const card of cardRows) {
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
        dues += Math.max(0, card.opening_balance_paise + (netMovementRow?.due ?? 0));
      }

      if (currentVersion !== versionRef.current || !enabled) return;

      const nextData: ReportsData = {
        reportTotals,
        categories,
        methods,
        trend,
        lentAndBorrowed,
        dues,
      };

      staleRef.current = false;
      dataRef.current = nextData;
      lastRangeRef.current = `${range.start}:${range.end}`;
      setData(nextData);
    } finally {
      if (currentVersion === versionRef.current && enabled) {
        setLoading(false);
      }
    }
  }, [currentDate, enabled, range.end, range.start]);

  useEffect(() => {
    let cancelled = false;
    const rangeKey = `${range.start}:${range.end}`;

    if (
      enabled &&
      (staleRef.current || dataRef.current === null || lastRangeRef.current !== rangeKey)
    ) {
      queueMicrotask(() => {
        if (!cancelled && enabled) {
          void fetchReports();
        }
      });
    }

    const unsubscribe = onDataChanged(() => {
      staleRef.current = true;
      if (!cancelled && enabled) {
        void fetchReports();
      }
    }, ['transactions', 'loans', 'accounts', 'categories', 'all']);

    const activeVersionRef = versionRef;
    return () => {
      cancelled = true;
      ++activeVersionRef.current;
      unsubscribe();
    };
  }, [enabled, fetchReports, range.end, range.start]);

  const clearData = useCallback(() => {
    ++versionRef.current;
    staleRef.current = true;
    dataRef.current = null;
    setData(null);
  }, []);

  return {
    data,
    loading,
    refresh: fetchReports,
    clearData,
  };
}
