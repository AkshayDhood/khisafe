import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getDatabase } from '../../../core/database/connection/expoClient';
import { onDataChanged } from '../../../core/database/initialization/notify';
import {
  getLoanDirections,
  listTransactions,
} from '../../../core/database/repositories/transactions';
import { useFinanceDataStore } from '../../../providers/FinanceDataContext';
import { parseDateInput } from '../../../shared/utils/dates';
import type {
  Account,
  Category,
  LedgerTransaction,
  LoanDirection,
} from '../../../shared/types/domain';
import {
  deriveTransactionsFromRecentCache,
  parsePaiseBoundary,
  RECENT_TRANSACTIONS_CACHE_LIMIT,
} from '../utils/transactionCache';
import type { TransactionFilterState } from './useFilteredTransactions';

const PAGE_SIZE = 30;

export function usePaginatedTransactions(
  enabled: boolean,
  _categories: Category[],
  accounts: Account[],
  currentDate: string,
  state: TransactionFilterState,
) {
  const store = useFinanceDataStore();
  const [initialSeed] = useState(() =>
    enabled
      ? deriveTransactionsFromRecentCache(store?.recentCache ?? null, accounts, currentDate, state)
      : ({ status: 'miss' } as const),
  );

  const [transactions, setTransactions] = useState<LedgerTransaction[]>(() =>
    initialSeed.status === 'exact' || initialSeed.status === 'partial'
      ? initialSeed.transactions
      : [],
  );
  const [loanDirectionMap, setLoanDirectionMap] = useState<ReadonlyMap<string, LoanDirection>>(
    () =>
      initialSeed.status === 'exact' || initialSeed.status === 'partial'
        ? initialSeed.loanDirectionMap
        : (store?.recentCache?.loanDirectionMap ?? new Map()),
  );
  const [loading, setLoading] = useState(() => {
    if (!enabled) return false;
    if (initialSeed.status === 'exact') return false;
    if (initialSeed.status === 'partial' && initialSeed.transactions.length > 0) return false;
    return true;
  });
  const [hasMore, setHasMore] = useState(() =>
    initialSeed.status === 'exact' || initialSeed.status === 'partial'
      ? initialSeed.hasMore
      : initialSeed.status === 'invalid'
        ? false
        : true,
  );

  const versionRef = useRef(0);
  const loadingMoreRef = useRef(false);
  const hasExactFreshCacheOnMount =
    enabled && initialSeed.status === 'exact' && Boolean(store && !store.recentStale);
  const staleRef = useRef(!hasExactFreshCacheOnMount);
  const loadedRef = useRef(
    initialSeed.status === 'exact' ||
      (initialSeed.status === 'partial' && initialSeed.transactions.length > 0),
  );
  const lastFilterKeyRef = useRef<string | null>(null);

  const creditCardAccountIds = useMemo(
    () =>
      accounts
        .filter((account) => account.type === 'credit_card' && !account.isArchived)
        .map((account) => account.id),
    [accounts],
  );
  const creditCardAccountIdsKey = creditCardAccountIds.join(',');

  const parsedFilters = useMemo(() => {
    let start: string | undefined;
    let end: string | undefined;
    try {
      start = state.start.trim() ? parseDateInput(state.start) : undefined;
      end = state.end.trim() ? parseDateInput(state.end) : undefined;
    } catch {
      return null;
    }
    if (
      (start && start > currentDate) ||
      (end && end > currentDate) ||
      (start && end && start > end)
    ) {
      return null;
    }

    return {
      kind: state.kind,
      categoryId: state.categoryId === 'all' ? undefined : state.categoryId,
      accountId: state.accountId || undefined,
      startDate: start,
      endDate: end,
      search: state.search.trim() || undefined,
      minPaise: parsePaiseBoundary(state.minimumAmount) ?? undefined,
      maxPaise: parsePaiseBoundary(state.maximumAmount) ?? undefined,
      creditCardAccountIds,
    };
    // Stabilize on primitive filter fields so inline filter state literals never re-trigger fetches.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    creditCardAccountIdsKey,
    currentDate,
    state.start,
    state.end,
    state.kind,
    state.categoryId,
    state.accountId,
    state.search,
    state.minimumAmount,
    state.maximumAmount,
  ]);

  const filterSignature = useMemo(
    () =>
      parsedFilters
        ? JSON.stringify({
            kind: parsedFilters.kind,
            categoryId: parsedFilters.categoryId ?? null,
            accountId: parsedFilters.accountId ?? null,
            startDate: parsedFilters.startDate ?? null,
            endDate: parsedFilters.endDate ?? null,
            search: parsedFilters.search ?? null,
            minPaise: parsedFilters.minPaise ?? null,
            maxPaise: parsedFilters.maxPaise ?? null,
            creditCardAccountIdsKey,
          })
        : 'invalid',
    [parsedFilters, creditCardAccountIdsKey],
  );

  const isUnfilteredTailQuery =
    Boolean(parsedFilters) &&
    parsedFilters?.kind === 'all' &&
    parsedFilters.categoryId === undefined &&
    parsedFilters.accountId === undefined &&
    parsedFilters.search === undefined &&
    parsedFilters.minPaise === undefined &&
    parsedFilters.maxPaise === undefined &&
    parsedFilters.endDate === currentDate;

  const fetchFirstPage = useCallback(async () => {
    if (!enabled) return;
    if (!parsedFilters) {
      setTransactions([]);
      setHasMore(false);
      setLoading(false);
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

      if (store && isUnfilteredTailQuery && rows.length >= RECENT_TRANSACTIONS_CACHE_LIMIT) {
        store.setRecentCache({
          items: rows.slice(0, RECENT_TRANSACTIONS_CACHE_LIMIT),
          hasMoreInDb: rows.length > RECENT_TRANSACTIONS_CACHE_LIMIT,
          loanDirectionMap: directions,
          currentDate,
        });
      }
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
  }, [currentDate, enabled, isUnfilteredTailQuery, parsedFilters, store]);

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
        setTransactions((prev) => {
          const seen = new Set(prev.map((item) => item.id));
          const uniqueNext = nextBatch.filter((item) => !seen.has(item.id));
          return uniqueNext.length > 0 ? [...prev, ...uniqueNext] : prev;
        });
        setHasMore(nextBatch.length === PAGE_SIZE);
      }
    } finally {
      loadingMoreRef.current = false;
    }
  }, [enabled, hasMore, loading, parsedFilters, transactions.length]);

  useEffect(() => {
    let cancelled = false;
    const filterChanged =
      lastFilterKeyRef.current !== null && lastFilterKeyRef.current !== filterSignature;
    if (enabled) {
      lastFilterKeyRef.current = filterSignature;
    }

    if (enabled && filterChanged) {
      const cachedForFilter = deriveTransactionsFromRecentCache(
        store?.recentCache ?? null,
        accounts,
        currentDate,
        state,
      );
      if (cachedForFilter.status === 'exact' && store && !store.recentStale) {
        staleRef.current = false;
        loadedRef.current = true;
        setTransactions(cachedForFilter.transactions);
        setLoanDirectionMap(cachedForFilter.loanDirectionMap);
        setHasMore(cachedForFilter.hasMore);
        setLoading(false);
      } else {
        staleRef.current = true;
        if (cachedForFilter.status === 'exact' || cachedForFilter.status === 'partial') {
          if (cachedForFilter.transactions.length > 0) {
            setTransactions(cachedForFilter.transactions);
            setLoanDirectionMap(cachedForFilter.loanDirectionMap);
          }
        }
      }
    }

    const isStoreStale = store ? store.recentStale : false;
    if (enabled && (staleRef.current || isStoreStale || !loadedRef.current)) {
      void fetchFirstPage();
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
    // Filter primitives are already reflected in filterSignature and fetchFirstPage.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, fetchFirstPage, filterSignature, store]);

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
