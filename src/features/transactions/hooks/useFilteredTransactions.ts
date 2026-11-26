import type { TransactionKindFilter } from '../utils/transactionFilters';

export type TransactionFilterState = {
  search: string;
  kind: TransactionKindFilter;
  categoryId: string;
  accountId?: string;
  start: string;
  end: string;
  minimumAmount: string;
  maximumAmount: string;
};
