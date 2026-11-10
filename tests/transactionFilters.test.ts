import { describe, expect, it } from '@jest/globals';
import type { LedgerTransaction } from '../src/shared/types/domain';
import {
  currentMonthRange,
  filterTransactions,
  getInitialTransactionFilters,
  homeTransactionRouteParams,
  resolveTransactionRouteFilter,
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
  it('builds and resolves Home transaction filter navigation parameters', () => {
    expect(homeTransactionRouteParams('today-spending', '2026-02-10')).toEqual({
      filter: 'today-spending',
      date: '2026-02-10',
    });
    expect(resolveTransactionRouteFilter('today-spending', '2026-02-10', '2026-02-10')).toEqual({
      kind: 'expense',
      start: '2026-02-10',
      end: '2026-02-10',
    });
    expect(homeTransactionRouteParams('credit-card-dues', '2026-02-10')).toEqual({
      filter: 'credit-card-dues',
    });
    expect(resolveTransactionRouteFilter('credit-card-dues', undefined, '2026-02-10')).toEqual({
      kind: 'credit_card_dues',
      start: '2026-02-01',
      end: '2026-02-10',
    });
  });

  it('initializes filters from route presets without replacing normal transaction defaults', () => {
    expect(getInitialTransactionFilters('today-spending', '2026-02-10', '2026-02-10')).toEqual({
      kind: 'expense',
      start: '2026-02-10',
      end: '2026-02-10',
      categoryId: 'all',
    });
    expect(getInitialTransactionFilters('credit-card-dues', undefined, '2026-02-10')).toEqual({
      kind: 'credit_card_dues',
      start: '2026-02-01',
      end: '2026-02-10',
      categoryId: 'all',
    });
    expect(getInitialTransactionFilters(undefined, undefined, '2026-02-10')).toEqual({
      kind: 'all',
      start: '2026-02-01',
      end: '2026-02-10',
      categoryId: 'all',
    });
  });

  it('applies the today-spending navigation preset to current-day expenses', () => {
    const preset = resolveTransactionRouteFilter('today-spending', '2026-02-10', '2026-02-10')!;
    const todayExpense = { ...transactions[0], id: 'expense-today', localDate: preset.start };
    expect(
      filterTransactions([todayExpense, ...transactions], {
        ...defaultOptions,
        kind: preset.kind,
        dateRange: { start: preset.start, end: preset.end },
      }).map((item) => item.id),
    ).toEqual(['expense-today']);
  });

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

  it('filters credit card due activity through the shared transaction filter', () => {
    const cardTransactions: LedgerTransaction[] = [
      {
        ...transactions[0],
        id: 'card-expense',
        accountId: 'card',
        localDate: '2026-02-10',
      },
      {
        ...transactions[0],
        id: 'bank-expense',
        accountId: 'bank',
        localDate: '2026-02-10',
      },
      {
        ...transactions[0],
        id: 'card-payment',
        type: 'credit_card_payment',
        accountId: 'bank',
        counterpartyAccountId: 'card',
        localDate: '2026-02-10',
      },
      {
        ...transactions[0],
        id: 'card-transfer',
        type: 'transfer',
        accountId: 'bank',
        counterpartyAccountId: 'card',
        localDate: '2026-02-10',
      },
    ];

    expect(
      filterTransactions(cardTransactions, {
        ...defaultOptions,
        kind: 'credit_card_dues',
        dateRange: { start: '2026-02-10', end: '2026-02-10' },
        creditCardAccountIds: ['card'],
      }).map((item) => item.id),
    ).toEqual(['card-expense', 'card-payment', 'card-transfer']);
    expect(
      filterTransactions(cardTransactions, {
        ...defaultOptions,
        creditCardAccountIds: ['card'],
      }),
    ).toHaveLength(cardTransactions.length);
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
