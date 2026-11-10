import { describe, expect, it } from '@jest/globals';
import type { LedgerTransaction } from '../src/shared/types/domain';
import {
  currentMonthRange,
  filterTransactions,
  transactionDisplaySign,
} from '../src/features/transactions/utils/transactionFilters';

const transactions: LedgerTransaction[] = [
  {
    id: 'expense-feb',
    type: 'expense',
    amountPaise: 250000,
    categoryId: 'food',
    accountId: 'bank',
    counterpartyAccountId: null,
    paymentMethod: 'upi',
    localDate: '2026-02-05',
    note: 'Lunch',
    merchant: 'Cafe',
    loanId: null,
    linkedTransactionId: null,
    createdAt: '',
    updatedAt: '',
  },
  {
    id: 'income-feb',
    type: 'income',
    amountPaise: 500000,
    categoryId: 'salary',
    accountId: 'bank',
    counterpartyAccountId: null,
    paymentMethod: 'bank_transfer',
    localDate: '2026-02-10',
    note: 'Payday',
    merchant: null,
    loanId: null,
    linkedTransactionId: null,
    createdAt: '',
    updatedAt: '',
  },
  {
    id: 'loan-feb',
    type: 'loan_given',
    amountPaise: 100000,
    categoryId: null,
    accountId: 'bank',
    counterpartyAccountId: null,
    paymentMethod: 'bank_transfer',
    localDate: '2026-02-11',
    note: null,
    merchant: 'Asha',
    loanId: 'loan',
    linkedTransactionId: null,
    createdAt: '',
    updatedAt: '',
  },
  {
    id: 'expense-jan',
    type: 'expense',
    amountPaise: 250000,
    categoryId: 'food',
    accountId: 'bank',
    counterpartyAccountId: null,
    paymentMethod: 'upi',
    localDate: '2026-01-31',
    note: 'Dinner',
    merchant: null,
    loanId: null,
    linkedTransactionId: null,
    createdAt: '',
    updatedAt: '',
  },
];

const defaultOptions = {
  categoryId: null,
  kind: 'all' as const,
  dateRange: { start: '2026-02-01', end: '2026-02-28' },
  search: '',
  minimumPaise: null,
  maximumPaise: null,
};

describe('transaction list filtering', () => {
  it('defaults the date range to the complete current month', () => {
    expect(currentMonthRange('2026-02-10')).toEqual({ start: '2026-02-01', end: '2026-02-28' });
  });

  it('applies category and type filters even when search is blank', () => {
    expect(
      filterTransactions(transactions, { ...defaultOptions, categoryId: 'food' }).map(
        (item) => item.id,
      ),
    ).toEqual(['expense-feb']);
    expect(
      filterTransactions(transactions, { ...defaultOptions, kind: 'income' }).map(
        (item) => item.id,
      ),
    ).toEqual(['income-feb']);
    expect(
      filterTransactions(transactions, { ...defaultOptions, kind: 'loans' }).map((item) => item.id),
    ).toEqual(['loan-feb']);
  });

  it('applies inclusive date and minimum/maximum amount filters', () => {
    expect(
      filterTransactions(transactions, {
        ...defaultOptions,
        dateRange: { start: '2026-02-10', end: '2026-02-11' },
        minimumPaise: 100000,
        maximumPaise: 500000,
      }).map((item) => item.id),
    ).toEqual(['income-feb', 'loan-feb']);
    expect(
      filterTransactions(transactions, {
        ...defaultOptions,
        minimumPaise: 250001,
        maximumPaise: 499999,
      }),
    ).toHaveLength(0);
  });

  it('searches transaction notes and merchants without bypassing other filters', () => {
    expect(
      filterTransactions(transactions, { ...defaultOptions, search: 'cafe' }).map(
        (item) => item.id,
      ),
    ).toEqual(['expense-feb']);
    expect(
      filterTransactions(transactions, {
        ...defaultOptions,
        search: 'cafe',
        kind: 'income',
      }),
    ).toHaveLength(0);
  });
});

describe('transaction amount signs', () => {
  it('shows income and loan receipts as positive, lent principal as negative, and repayments by loan direction', () => {
    expect(transactionDisplaySign('income')).toBe('+');
    expect(transactionDisplaySign('loan_received')).toBe('+');
    expect(transactionDisplaySign('loan_given')).toBe('-');
    expect(transactionDisplaySign('loan_repayment', 'lent')).toBe('+');
    expect(transactionDisplaySign('loan_repayment', 'borrowed')).toBe('-');
    expect(transactionDisplaySign('loan_repayment')).toBe('');
    expect(transactionDisplaySign('transfer')).toBe('');
    expect(transactionDisplaySign('credit_card_payment')).toBe('');
  });
});
