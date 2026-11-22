import {
  isLocalDateString,
  monthRangeFromYearMonth,
  startOfMonth,
  yearMonthOf,
} from '../../../shared/utils/dates';
import type { DateRange, LedgerTransaction } from '../../../shared/types/domain';

export type TransactionKindFilter = 'all' | 'expense' | 'income' | 'loans' | 'credit_card_dues';
export type HomeTransactionPreset = 'today-spending' | 'credit-card-dues';

export type TransactionFilterOptions = {
  categoryId: string | null;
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

export function resolveTransactionRouteFilter(
  filter: string | string[] | undefined,
  date: string | string[] | undefined,
  today: string,
): { kind: TransactionKindFilter; start: string; end: string } | null {
  const selectedFilter = Array.isArray(filter) ? filter[0] : filter;
  const selectedDate = Array.isArray(date) ? date[0] : date;
  if (selectedFilter === 'today-spending') {
    const filterDate =
      selectedDate && isLocalDateString(selectedDate) && selectedDate <= today
        ? selectedDate
        : today;
    return { kind: 'expense', start: filterDate, end: filterDate };
  }
  if (selectedFilter === 'credit-card-dues') {
    return { kind: 'credit_card_dues', start: startOfMonth(today), end: today };
  }
  return null;
}

export function getInitialTransactionFilters(
  filter: string | string[] | undefined,
  date: string | string[] | undefined,
  today: string,
): { kind: TransactionKindFilter; start: string; end: string; categoryId: string } {
  const preset = resolveTransactionRouteFilter(filter, date, today);
  return preset
    ? { ...preset, categoryId: 'all' }
    : { kind: 'all', start: startOfMonth(today), end: today, categoryId: 'all' };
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
