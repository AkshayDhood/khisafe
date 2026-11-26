import { isFutureLocalDate, isLocalDateString, toLocalDateString } from './dates';
import type {
  Account,
  AccountType,
  LedgerTransaction,
  Loan,
  PaymentMethod,
  TransactionType,
} from '../types/domain';

export function isAccountCompatibleWithPaymentMethod(
  accountType: AccountType,
  paymentMethod: PaymentMethod | null | undefined,
  transactionType?: TransactionType,
): boolean {
  if (transactionType === 'income' && accountType === 'credit_card') {
    return false;
  }
  switch (paymentMethod) {
    case 'cash':
      return accountType === 'cash';
    case 'upi':
    case 'debit_card':
    case 'bank_transfer':
      return accountType === 'bank' || accountType === 'savings';
    case 'credit_card':
      return accountType === 'credit_card';
    case 'other':
    default:
      return true;
  }
}

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

export function requirePositivePaise(amountPaise: number): number {
  if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) {
    throw new ValidationError('Amount must be greater than zero');
  }
  return amountPaise;
}

export function requireLocalDate(value: string): string {
  if (!isLocalDateString(value)) {
    throw new ValidationError('Enter a valid date');
  }
  return value;
}

export function requireNotFutureTransactionDate(
  _type: TransactionType,
  localDate: string,
  today = toLocalDateString(),
): void {
  if (isFutureLocalDate(localDate, today)) {
    throw new ValidationError('Transactions cannot be dated in the future');
  }
}

function requirePaymentMethod(
  value: PaymentMethod | null,
  required: boolean,
): PaymentMethod | null {
  if (required && !value) {
    throw new ValidationError('Payment method is required');
  }
  return value;
}

export function validateTransactionInput(input: {
  type: TransactionType;
  amountPaise: number;
  categoryId: string | null;
  accountId: string | null;
  counterpartyAccountId: string | null;
  paymentMethod: PaymentMethod | null;
  localDate: string;
  loanId: string | null;
  linkedTransactionId: string | null;
  accounts: Account[];
}): void {
  requirePositivePaise(input.amountPaise);
  requireLocalDate(input.localDate);
  requireNotFutureTransactionDate(input.type, input.localDate);
  const account = input.accounts.find((item) => item.id === input.accountId);
  const counterparty = input.accounts.find((item) => item.id === input.counterpartyAccountId);

  switch (input.type) {
    case 'income':
    case 'expense':
      if (!input.categoryId) {
        throw new ValidationError('Category is required');
      }
      if (!account || account.isArchived) {
        throw new ValidationError('Choose an active account');
      }
      if (input.type === 'income' && account.type === 'credit_card') {
        throw new ValidationError('Income cannot be deposited to a credit card');
      }
      const method = requirePaymentMethod(input.paymentMethod, true);
      if (!isAccountCompatibleWithPaymentMethod(account.type, method, input.type)) {
        throw new ValidationError('Selected account is not compatible with this payment method');
      }
      break;
    case 'transfer':
      if (!account || !counterparty) {
        throw new ValidationError('Choose source and destination accounts');
      }
      if (account.type === 'credit_card' || counterparty.type === 'credit_card') {
        throw new ValidationError('Use a card payment to pay a credit card');
      }
      if (account.id === counterparty.id) {
        throw new ValidationError('Source and destination must be different');
      }
      if (account.isArchived || counterparty.isArchived) {
        throw new ValidationError('Transfers require active accounts');
      }
      break;
    case 'loan_given':
    case 'loan_received':
      if (!account || account.isArchived || account.type === 'credit_card') {
        throw new ValidationError('Loans must use an active cash or bank account');
      }
      break;
    case 'loan_repayment':
      if (!input.loanId) {
        throw new ValidationError('Loan is required for a repayment');
      }
      if (!account || account.isArchived || account.type === 'credit_card') {
        throw new ValidationError('Repayments must use an active cash or bank account');
      }
      break;
    case 'credit_card_payment':
      if (!account || account.type === 'credit_card' || account.isArchived) {
        throw new ValidationError('Pay a credit card from an active cash or bank account');
      }
      if (!counterparty || counterparty.type !== 'credit_card' || counterparty.isArchived) {
        throw new ValidationError('Choose the credit card being paid');
      }
      break;
    case 'refund':
      if (!account || account.isArchived) {
        throw new ValidationError('Choose the account receiving the refund');
      }
      const refundMethod = requirePaymentMethod(input.paymentMethod, true);
      if (!isAccountCompatibleWithPaymentMethod(account.type, refundMethod, input.type)) {
        throw new ValidationError('Selected account is not compatible with this payment method');
      }
      if (!input.linkedTransactionId && !input.categoryId) {
        throw new ValidationError('Category is required');
      }
      break;
    default:
      throw new ValidationError('Unsupported transaction type');
  }
}

export function assertCanDeleteTransaction(
  tx: LedgerTransaction,
  all: LedgerTransaction[],
  loans: Loan[],
): void {
  if (tx.type === 'expense') {
    const hasRefund = all.some(
      (item) => item.type === 'refund' && item.linkedTransactionId === tx.id,
    );
    if (hasRefund) {
      throw new ValidationError('Delete related refunds before deleting this expense');
    }
  }
  if (tx.type === 'loan_given' || tx.type === 'loan_received') {
    const loan = loans.find((item) => item.id === tx.loanId);
    if (loan) {
      const laterActivity = all.some((item) => item.loanId === loan.id && item.id !== tx.id);
      if (laterActivity) {
        throw new ValidationError('Delete loan repayments before deleting this loan');
      }
    }
  }
}
