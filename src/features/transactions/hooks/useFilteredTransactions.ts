import { useMemo } from 'react';
import { filterTransactions, type TransactionKindFilter } from '../utils/transactionFilters';
import { parseDateInput } from '../../../shared/utils/dates';
import type { Account, Category, LedgerTransaction } from '../../../shared/types/domain';

export type TransactionFilterState = {
  search: string;
  kind: TransactionKindFilter;
  categoryId: string;
  start: string;
  end: string;
  minimumAmount: string;
  maximumAmount: string;
};

function parseBoundary(value: string): number | null {
  if (!value.trim()) return null;
  const parsed = Number(value.trim().replace(/,/g, ''));
  return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed * 100) : null;
}

export function useFilteredTransactions(
  transactions: LedgerTransaction[] | null,
  categories: Category[],
  accounts: Account[],
  currentDate: string,
  state: TransactionFilterState,
): LedgerTransaction[] {
  const categoryMap = useMemo(
    () => new Map(categories.map((category) => [category.id, category])),
    [categories],
  );
  const accountMap = useMemo(
    () => new Map(accounts.map((account) => [account.id, account])),
    [accounts],
  );
  const creditCardAccountIds = useMemo(
    () =>
      accounts
        .filter((account) => account.type === 'credit_card' && !account.isArchived)
        .map((account) => account.id),
    [accounts],
  );

  return useMemo(() => {
    if (!transactions) return [];
    let start: string;
    let end: string;
    try {
      start = parseDateInput(state.start);
      end = parseDateInput(state.end);
    } catch {
      return [];
    }
    if (start > currentDate || end > currentDate || start > end) return [];

    const filtered = filterTransactions(transactions, {
      categoryId: state.categoryId === 'all' ? null : state.categoryId,
      kind: state.kind,
      dateRange: { start, end },
      search: '',
      minimumPaise: parseBoundary(state.minimumAmount),
      maximumPaise: parseBoundary(state.maximumAmount),
      creditCardAccountIds,
    });
    const query = state.search.trim().toLowerCase();
    if (!query) return filtered;

    return filtered.filter((item) => {
      const category = item.categoryId ? (categoryMap.get(item.categoryId)?.name ?? '') : '';
      const account = item.accountId ? (accountMap.get(item.accountId)?.name ?? '') : '';
      const counterparty = item.counterpartyAccountId
        ? (accountMap.get(item.counterpartyAccountId)?.name ?? '')
        : '';
      return (
        `${category} ${account} ${counterparty}`.toLowerCase().includes(query) ||
        `${item.note ?? ''} ${item.merchant ?? ''}`.toLowerCase().includes(query)
      );
    });
  }, [accountMap, categoryMap, creditCardAccountIds, currentDate, state, transactions]);
}
