import { parseDateInput } from '../../../shared/utils/dates';
import type { Account, LedgerTransaction, LoanDirection } from '../../../shared/types/domain';
import type { TransactionFilterState } from '../hooks/useFilteredTransactions';
import { filterTransactions } from './transactionFilters';

export const RECENT_TRANSACTIONS_CACHE_LIMIT = 20;

export type RecentTransactionsCache = {
  items: LedgerTransaction[];
  hasMoreInDb: boolean;
  loanDirectionMap: ReadonlyMap<string, LoanDirection>;
  currentDate: string;
};

type CachedTransactionSeed =
  | { status: 'invalid' }
  | { status: 'miss' }
  | {
      status: 'exact' | 'partial';
      transactions: LedgerTransaction[];
      loanDirectionMap: ReadonlyMap<string, LoanDirection>;
      hasMore: boolean;
    };

export function parsePaiseBoundary(value: string): number | null {
  if (!value.trim()) return null;
  const parsed = Number(value.trim().replace(/,/g, ''));
  return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed * 100) : null;
}

export function deriveTransactionsFromRecentCache(
  cache: RecentTransactionsCache | null,
  accounts: Account[],
  currentDate: string,
  state: TransactionFilterState,
): CachedTransactionSeed {
  let startDate: string;
  let endDate: string;
  try {
    startDate = parseDateInput(state.start);
    endDate = parseDateInput(state.end);
  } catch {
    return { status: 'invalid' };
  }
  if (startDate > currentDate || endDate > currentDate || startDate > endDate) {
    return { status: 'invalid' };
  }

  if (!cache || cache.currentDate !== currentDate) {
    return { status: 'miss' };
  }

  const minPaise = parsePaiseBoundary(state.minimumAmount);
  const maxPaise = parsePaiseBoundary(state.maximumAmount);
  const creditCardAccountIds = accounts
    .filter((account) => account.type === 'credit_card' && !account.isArchived)
    .map((account) => account.id);

  const filtered = filterTransactions(cache.items, {
    categoryId: state.categoryId === 'all' ? null : state.categoryId,
    accountId: state.accountId && state.accountId !== 'all' ? state.accountId : null,
    kind: state.kind,
    dateRange: { start: startDate, end: endDate },
    search: state.search,
    minimumPaise: minPaise,
    maximumPaise: maxPaise,
    creditCardAccountIds,
  });

  // Cache is sorted newest-first across all transactions up to currentDate.
  // If there are no older transactions in SQLite or the cache already crosses before startDate,
  // every matching transaction in [startDate, endDate] is guaranteed to be in `filtered`.
  const coversRange = !cache.hasMoreInDb || cache.items.some((item) => item.localDate < startDate);

  if (coversRange) {
    return {
      status: 'exact',
      transactions: filtered,
      loanDirectionMap: cache.loanDirectionMap,
      hasMore: false,
    };
  }

  // Unfiltered default view up to currentDate uses the exact same newest-first slice as SQLite.
  const isUnfilteredCurrentTail =
    state.kind === 'all' &&
    state.categoryId === 'all' &&
    (!state.accountId || state.accountId === 'all') &&
    !state.search.trim() &&
    minPaise === null &&
    maxPaise === null &&
    endDate === currentDate;

  if (isUnfilteredCurrentTail && filtered.length === cache.items.length && filtered.length > 0) {
    return {
      status: 'exact',
      transactions: filtered,
      loanDirectionMap: cache.loanDirectionMap,
      hasMore: true,
    };
  }

  return {
    status: 'partial',
    transactions: filtered,
    loanDirectionMap: cache.loanDirectionMap,
    hasMore: true,
  };
}
