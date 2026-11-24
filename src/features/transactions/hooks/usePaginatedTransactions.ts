import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getDatabase } from '../../../core/database/connection/expoClient';
import { onDataChanged } from '../../../core/database/initialization/notify';
import {
  getLoanDirections,
  listTransactions,
} from '../../../core/database/repositories/transactions';
import { parseDateInput } from '../../../shared/utils/dates';
import type {
  Account,
  Category,
  LedgerTransaction,
  LoanDirection,
} from '../../../shared/types/domain';
import type { TransactionFilterState } from './useFilteredTransactions';

const PAGE_SIZE = 30;

function parseBoundary(value: string): number | null {
  if (!value.trim()) return null;
  const parsed = Number(value.trim().replace(/,/g, ''));
  return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed * 100) : null;
}

export function usePaginatedTransactions(
  enabled: boolean,
  _categories: Category[],
  accounts: Account[],
  currentDate: string,
  state: TransactionFilterState,
) {
  const [transactions, setTransactions] = useState<LedgerTransaction[]>([]);
  const [loanDirectionMap, setLoanDirectionMap] = useState<ReadonlyMap<string, LoanDirection>>(
    () => new Map(),
  );
  const [loading, setLoading] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const versionRef = useRef(0);
  const loadingMoreRef = useRef(false);
  const staleRef = useRef(true);
  const loadedRef = useRef(false);

  const creditCardAccountIds = useMemo(
    () =>
      accounts
        .filter((account) => account.type === 'credit_card' && !account.isArchived)
        .map((account) => account.id),
    [accounts],
  );

  const parsedFilters = useMemo(() => {
    let start: string;
    let end: string;
    try {
      start = parseDateInput(state.start);
      end = parseDateInput(state.end);
    } catch {
      return null;
    }
    if (start > currentDate || end > currentDate || start > end) return null;

    return {
      kind: state.kind,
      categoryId: state.categoryId === 'all' ? undefined : state.categoryId,
      startDate: start,
      endDate: end,
      search: state.search.trim() || undefined,
      minPaise: parseBoundary(state.minimumAmount) ?? undefined,
      maxPaise: parseBoundary(state.maximumAmount) ?? undefined,
      creditCardAccountIds,
    };
  }, [creditCardAccountIds, currentDate, state]);

  const fetchFirstPage = useCallback(async () => {
    if (!enabled) return;
    if (!parsedFilters) {
      setTransactions([]);
      setHasMore(false);
      return;
    }

    const currentVersion = ++versionRef.current;
    if (!loadedRef.current) {
      setLoading(true);
    }
    try {
      const db = await getDatabase();
      const [rows, directions] = await Promise.all([
        listTransactions(db, {
          ...parsedFilters,
          limit: PAGE_SIZE,
          offset: 0,
        }),
        getLoanDirections(db),
      ]);

      if (currentVersion !== versionRef.current || !enabled) return;

      staleRef.current = false;
      loadedRef.current = true;
      setTransactions(rows);
      setLoanDirectionMap(directions);
      setHasMore(rows.length === PAGE_SIZE);
    } catch {
      if (currentVersion === versionRef.current && enabled) {
        setTransactions([]);
        setHasMore(false);
      }
    } finally {
      if (currentVersion === versionRef.current && enabled) {
        setLoading(false);
      }
    }
  }, [enabled, parsedFilters]);

  const loadMore = useCallback(async () => {
    if (!enabled || !hasMore || loading || loadingMoreRef.current || !parsedFilters) return;
    loadingMoreRef.current = true;
    const currentVersion = versionRef.current;
    try {
      const db = await getDatabase();
      const nextBatch = await listTransactions(db, {
        ...parsedFilters,
        limit: PAGE_SIZE,
        offset: transactions.length,
      });

      if (currentVersion === versionRef.current && enabled) {
        setTransactions((prev) => [...prev, ...nextBatch]);
        setHasMore(nextBatch.length === PAGE_SIZE);
      }
    } finally {
      loadingMoreRef.current = false;
    }
  }, [enabled, hasMore, loading, parsedFilters, transactions.length]);

  useEffect(() => {
    let cancelled = false;

    if (enabled && (staleRef.current || !loadedRef.current)) {
      queueMicrotask(() => {
        if (!cancelled && enabled) {
          void fetchFirstPage();
        }
      });
    }

    const unsubscribe = onDataChanged(() => {
      staleRef.current = true;
      if (!cancelled && enabled) {
        void fetchFirstPage();
      }
    }, ['transactions', 'loans', 'all']);

    const activeVersionRef = versionRef;
    return () => {
      cancelled = true;
      ++activeVersionRef.current;
      unsubscribe();
    };
  }, [enabled, fetchFirstPage]);

  const clearData = useCallback(() => {
    ++versionRef.current;
    staleRef.current = true;
    loadedRef.current = false;
    setTransactions([]);
    setLoanDirectionMap(new Map());
    setHasMore(false);
  }, []);

  return {
    transactions,
    loanDirectionMap,
    loading,
    hasMore,
    loadMore,
    refresh: fetchFirstPage,
    clearData,
  };
}
