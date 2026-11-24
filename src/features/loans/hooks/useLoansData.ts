import { useCallback, useEffect, useRef, useState } from 'react';
import { getDatabase } from '../../../core/database/connection/expoClient';
import { onDataChanged } from '../../../core/database/initialization/notify';
import { listLoans, listRepayments } from '../../../core/database/repositories/loans';
import { listTransactions } from '../../../core/database/repositories/transactions';
import { loanTotals } from '../../home/services/accounting';
import type { LedgerTransaction, Loan, LoanRepayment } from '../../../shared/types/domain';

export type LoansData = {
  loans: Loan[];
  repayments: LoanRepayment[];
  loanTransactions: LedgerTransaction[];
  lentAndBorrowed: { lentPaise: number; borrowedPaise: number };
  loanDirectionMap: ReadonlyMap<string, 'lent' | 'borrowed' | 'settled'>;
};

export function useLoansData(enabled: boolean) {
  const [data, setData] = useState<LoansData | null>(null);
  const [loading, setLoading] = useState(true);
  const versionRef = useRef(0);
  const staleRef = useRef(true);
  const dataRef = useRef<LoansData | null>(null);

  const fetchLoans = useCallback(async () => {
    if (!enabled) return;
    const currentVersion = ++versionRef.current;
    if (dataRef.current === null) {
      setLoading(true);
    }
    try {
      const db = await getDatabase();
      const [loans, repayments, allLoanTxs] = await Promise.all([
        listLoans(db),
        listRepayments(db),
        listTransactions(db, {
          types: ['loan_given', 'loan_received'],
        }),
      ]);

      if (currentVersion !== versionRef.current || !enabled) return;

      const loanTransactions = allLoanTxs.filter((tx) => tx.loanId);
      const lentAndBorrowed = loanTotals(loans, repayments);
      const loanDirectionMap = new Map(loans.map((loan) => [loan.id, loan.direction]));

      if (currentVersion !== versionRef.current || !enabled) return;

      const nextData: LoansData = {
        loans,
        repayments,
        loanTransactions,
        lentAndBorrowed,
        loanDirectionMap,
      };

      staleRef.current = false;
      dataRef.current = nextData;
      setData(nextData);
    } finally {
      if (currentVersion === versionRef.current && enabled) {
        setLoading(false);
      }
    }
  }, [enabled]);

  useEffect(() => {
    let cancelled = false;

    if (enabled && (staleRef.current || dataRef.current === null)) {
      queueMicrotask(() => {
        if (!cancelled && enabled) {
          void fetchLoans();
        }
      });
    }

    const unsubscribe = onDataChanged(() => {
      staleRef.current = true;
      if (!cancelled && enabled) {
        void fetchLoans();
      }
    }, ['loans', 'transactions', 'all']);

    const activeVersionRef = versionRef;
    return () => {
      cancelled = true;
      ++activeVersionRef.current;
      unsubscribe();
    };
  }, [enabled, fetchLoans]);

  const clearData = useCallback(() => {
    ++versionRef.current;
    staleRef.current = true;
    dataRef.current = null;
    setData(null);
  }, []);

  return {
    data,
    loading,
    refresh: fetchLoans,
    clearData,
  };
}
