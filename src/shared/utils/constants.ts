import { Choice } from '../types/appTypes';

export const PAYMENT_OPTIONS: Choice[] = [
  { label: 'Cash', value: 'cash' },
  { label: 'UPI', value: 'upi' },
  { label: 'Debit card', value: 'debit_card' },
  { label: 'Credit card', value: 'credit_card' },
  { label: 'Bank transfer', value: 'bank_transfer' },
  { label: 'Other', value: 'other' },
];

export const ACCOUNT_OPTIONS: Choice[] = [
  { label: 'Cash', value: 'cash' },
  { label: 'Bank', value: 'bank' },
  { label: 'Savings', value: 'savings' },
  { label: 'Credit card', value: 'credit_card' },
];

export const TRANSACTION_OPTIONS: Choice[] = [
  { label: 'Expense', value: 'expense' },
  { label: 'Income', value: 'income' },
  { label: 'Transfer', value: 'transfer' },
  { label: 'Card payment', value: 'credit_card_payment' },
  { label: 'Refund', value: 'refund' },
];
