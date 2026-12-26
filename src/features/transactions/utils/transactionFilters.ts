import {
  isLocalDateString,
  monthRangeFromYearMonth,
  startOfMonth,
  yearMonthOf,
} from '../../../shared/utils/dates';
import type { Account, DateRange, LedgerTransaction } from '../../../shared/types/domain';

export type TransactionKindFilter = 'all' | 'expense' | 'income' | 'loans' | 'credit_card_dues';
type HomeTransactionPreset = 'today-spending' | 'credit-card-dues';

type TransactionFilterOptions = {
  categoryId: string | null;
  accountId?: string | null;
  kind: TransactionKindFilter;
  dateRange: DateRange;
  search: string;
  minimumPaise: number | null;
  maximumPaise: number | null;
  creditCardAccountIds?: string[];
};

export function homeTransactionRouteParams(
  preset: HomeTransactionPreset,
  today: string,
): { filter: string; date?: string } {
  return preset === 'today-spending'
    ? { filter: 'today-spending', date: today }
    : { filter: 'credit-card-dues' };
}

export function categoryTransactionRouteParams(input: {
  categoryId: string;
  kind?: TransactionKindFilter;
  start: string;
  end: string;
  today?: string;
}): { filter: string; categoryId: string; start: string; end: string } {
  const maxDate = input.today && isLocalDateString(input.today) ? input.today : undefined;
  const clampedStart =
    maxDate && input.start > maxDate ? maxDate : input.start;
  const clampedEnd =
    maxDate && input.end > maxDate ? maxDate : input.end;
  return {
    filter: input.kind ?? 'expense',
    categoryId: input.categoryId,
    start: clampedStart,
    end: clampedEnd < clampedStart ? clampedStart : clampedEnd,
  };
}

function isTransactionKindFilter(value: string | undefined): value is TransactionKindFilter {
  return (
    value === 'all' ||
    value === 'expense' ||
    value === 'income' ||
    value === 'loans' ||
    value === 'credit_card_dues'
  );
}

export function resolveTransactionRouteFilter(
  filter: string | string[] | undefined,
  date: string | string[] | undefined,
  today: string,
  extra?: {
    categoryId?: string | string[];
    start?: string | string[];
    end?: string | string[];
  },
): { kind: TransactionKindFilter; start: string; end: string; categoryId: string } | null {
  const selectedFilter = Array.isArray(filter) ? filter[0] : filter;
  const selectedDate = Array.isArray(date) ? date[0] : date;
  const selectedCategoryId = Array.isArray(extra?.categoryId)
    ? extra?.categoryId[0]
    : extra?.categoryId;
  const selectedStart = Array.isArray(extra?.start) ? extra?.start[0] : extra?.start;
  const selectedEnd = Array.isArray(extra?.end) ? extra?.end[0] : extra?.end;

  if (selectedFilter === 'today-spending') {
    const filterDate =
      selectedDate && isLocalDateString(selectedDate) && selectedDate <= today
        ? selectedDate
        : today;
    return { kind: 'expense', start: filterDate, end: filterDate, categoryId: 'all' };
  }
  if (selectedFilter === 'credit-card-dues') {
    return { kind: 'credit_card_dues', start: startOfMonth(today), end: today, categoryId: 'all' };
  }
  if (selectedCategoryId && selectedCategoryId.trim() && selectedCategoryId !== 'all') {
    const kind: TransactionKindFilter = isTransactionKindFilter(selectedFilter)
      ? selectedFilter
      : 'expense';
    const rawStart =
      selectedStart && isLocalDateString(selectedStart) ? selectedStart : startOfMonth(today);
    const rawEnd = selectedEnd && isLocalDateString(selectedEnd) ? selectedEnd : today;
    const clampedStart = rawStart > today ? today : rawStart;
    const clampedEnd = rawEnd > today ? today : rawEnd;
    return {
      kind,
      categoryId: selectedCategoryId.trim(),
      start: clampedStart,
      end: clampedEnd < clampedStart ? clampedStart : clampedEnd,
    };
  }
  return null;
}

export function getInitialTransactionFilters(
  filter: string | string[] | undefined,
  date: string | string[] | undefined,
  today: string,
  extra?: {
    categoryId?: string | string[];
    start?: string | string[];
    end?: string | string[];
  },
): { kind: TransactionKindFilter; start: string; end: string; categoryId: string } {
  const preset = resolveTransactionRouteFilter(filter, date, today, extra);
  return preset ?? { kind: 'all', start: startOfMonth(today), end: today, categoryId: 'all' };
}

export function currentMonthRange(today: string): DateRange {
  return monthRangeFromYearMonth(yearMonthOf(today));
}

export function filterTransactions(
  transactions: LedgerTransaction[],
  options: TransactionFilterOptions,
): LedgerTransaction[] {
  const search = options.search.trim().toLowerCase();
  return transactions.filter((transaction) => {
    if (options.categoryId && transaction.categoryId !== options.categoryId) return false;
    if (
      options.accountId &&
      transaction.accountId !== options.accountId &&
      transaction.counterpartyAccountId !== options.accountId
    )
      return false;
    if (
      options.kind === 'expense' &&
      transaction.type !== 'expense' &&
      transaction.type !== 'refund'
    )
      return false;
    if (options.kind === 'income' && transaction.type !== 'income') return false;
    if (
      options.kind === 'loans' &&
      transaction.type !== 'loan_given' &&
      transaction.type !== 'loan_received' &&
      transaction.type !== 'loan_repayment'
    )
      return false;
    if (
      options.kind === 'credit_card_dues' &&
      !options.creditCardAccountIds?.some(
        (accountId) =>
          ((transaction.type === 'expense' || transaction.type === 'refund') &&
            transaction.accountId === accountId) ||
          (transaction.type === 'credit_card_payment' &&
            transaction.counterpartyAccountId === accountId) ||
          (transaction.type === 'transfer' &&
            (transaction.accountId === accountId ||
              transaction.counterpartyAccountId === accountId)),
      )
    )
      return false;
    if (
      transaction.localDate < options.dateRange.start ||
      transaction.localDate > options.dateRange.end
    )
      return false;
    if (options.minimumPaise != null && transaction.amountPaise < options.minimumPaise)
      return false;
    if (options.maximumPaise != null && transaction.amountPaise > options.maximumPaise)
      return false;
    if (!search) return true;
    return `${transaction.note ?? ''} ${transaction.merchant ?? ''}`.toLowerCase().includes(search);
  });
}

export function accountsForTransactionKind(
  accounts: readonly Account[],
  kind: TransactionKindFilter,
): Account[] {
  if (kind === 'income') {
    return accounts.filter((account) => account.type !== 'credit_card');
  }
  if (kind === 'credit_card_dues') {
    return accounts.filter((account) => account.type === 'credit_card');
  }
  return accounts.filter((account) => kind !== 'loans' || account.type !== 'credit_card');
}

export function normalizeTransactionAccountFilter(
  accountId: string,
  accounts: readonly Account[],
  kind: TransactionKindFilter,
): string {
  if (accountId === 'all') return accountId;
  return accountsForTransactionKind(accounts, kind).some((account) => account.id === accountId)
    ? accountId
    : 'all';
}

export function transactionAccountDisplay(
  transaction: LedgerTransaction,
  accounts: ReadonlyMap<string, Account>,
): string {
  const primaryName = transaction.accountId
    ? (accounts.get(transaction.accountId)?.name ?? 'Account unavailable')
    : 'Account unavailable';
  const counterpartyName = transaction.counterpartyAccountId
    ? (accounts.get(transaction.counterpartyAccountId)?.name ?? 'Account unavailable')
    : 'Account unavailable';

  if (transaction.type === 'income') return `Received In · ${primaryName}`;
  if (transaction.type === 'expense' || transaction.type === 'refund') {
    return `Paid From · ${primaryName}`;
  }
  if (transaction.type === 'transfer') {
    return `From Account · ${primaryName} → To Account · ${counterpartyName}`;
  }
  if (transaction.type === 'credit_card_payment') {
    return `Paid From · ${primaryName} · Credit Card · ${counterpartyName}`;
  }
  return primaryName;
}

export function transactionAccountFieldLabel(type: string, field: string): string {
  if (field === 'counterpartyAccountId') {
    return type === 'transfer' ? 'To Account' : 'Credit Card';
  }
  if (type === 'income') return 'Received In';
  if (type === 'transfer') return 'From Account';
  if (type === 'expense' || type === 'refund' || type === 'credit_card_payment') {
    return 'Paid From';
  }
  return 'Account';
}

export function transactionDisplaySign(
  type: LedgerTransaction['type'],
  loanDirection?: 'lent' | 'borrowed' | 'settled',
): '+' | '-' | '' {
  if (type === 'income' || type === 'refund' || type === 'loan_received') return '+';
  if (type === 'loan_repayment')
    return loanDirection === 'borrowed' ? '-' : loanDirection === 'lent' ? '+' : '';
  if (type === 'expense' || type === 'loan_given') return '-';
  return '';
}
