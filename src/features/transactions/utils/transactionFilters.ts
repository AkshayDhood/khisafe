import { monthRangeFromYearMonth, yearMonthOf } from '../../../shared/utils/dates';
import type { DateRange, LedgerTransaction } from '../../../shared/types/domain';

export type TransactionKindFilter = 'all' | 'expense' | 'income' | 'loans';

export type TransactionFilterOptions = {
  categoryId: string | null;
  kind: TransactionKindFilter;
  dateRange: DateRange;
  search: string;
  minimumPaise: number | null;
  maximumPaise: number | null;
};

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
  loanDirection?: 'lent' | 'borrowed',
): '+' | '-' | '' {
  if (type === 'income' || type === 'refund' || type === 'loan_received') return '+';
  if (type === 'loan_repayment')
    return loanDirection === 'borrowed' ? '-' : loanDirection === 'lent' ? '+' : '';
  if (type === 'expense' || type === 'loan_given') return '-';
  return '';
}
