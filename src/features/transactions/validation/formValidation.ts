import { isFutureLocalDate, parseDateInput } from '../../../shared/utils/dates';
import { parseRupeeInput } from '../../../shared/utils/money';
import { isAccountCompatibleWithPaymentMethod } from '../../../shared/utils/validation';
import type { AccountType, PaymentMethod, TransactionType } from '../../../shared/types/domain';

type FormChoice = { value: string; type?: string };
type FormField = { key: string; options?: FormChoice[] };

type TransactionFormOptions = {
  accounts: FormChoice[];
  categories: FormChoice[];
  refundableTransactionIds: string[];
  paymentMethods: string[];
};

function parseFormDate(value: string | undefined): string | null {
  if (!value?.trim()) return null;
  try {
    return parseDateInput(value);
  } catch {
    return null;
  }
}

export function validateTransactionForm(
  values: Record<string, string>,
  options: TransactionFormOptions,
  today: string,
): string | null {
  const allowedTypes: TransactionType[] = [
    'income',
    'expense',
    'transfer',
    'credit_card_payment',
    'refund',
  ];
  const type = values.type as TransactionType;
  if (!allowedTypes.includes(type)) return 'Choose a transaction type';
  try {
    parseRupeeInput(values.amount ?? '');
  } catch (error) {
    return error instanceof Error ? error.message : 'Enter a valid amount';
  }
  const localDate = parseFormDate(values.localDate);
  if (!localDate) return 'Enter a valid transaction date';
  if (isFutureLocalDate(localDate, today)) return 'Transaction dates cannot be in the future';

  const account = options.accounts.find((item) => item.value === values.accountId);
  if (!account) return 'Choose an active account';
  const counterparty = options.accounts.find((item) => item.value === values.counterpartyAccountId);
  if (type === 'income' || type === 'expense') {
    const category = options.categories.find((item) => item.value === values.categoryId);
    if (!category || category.type !== type) return 'Choose a category';
    if (type === 'income' && account.type === 'credit_card')
      return 'Income cannot be deposited to a credit card';
    if (!options.paymentMethods.includes(values.paymentMethod)) {
      return 'Choose a payment method';
    }
    if (
      !isAccountCompatibleWithPaymentMethod(
        account.type as AccountType,
        values.paymentMethod as PaymentMethod,
        type,
      )
    ) {
      return 'Choose an account compatible with the selected payment method';
    }
    if (
      !isAccountCompatibleWithPaymentMethod(
        account.type as AccountType,
        values.paymentMethod as PaymentMethod,
        type,
      )
    ) {
      return 'Choose an account compatible with the selected payment method';
    }
  } else if (type === 'transfer') {
    if (!counterparty) return 'Choose source and destination accounts';
    if (account.type === 'credit_card' || counterparty.type === 'credit_card') {
      return 'Use a card payment to pay a credit card';
    }
    if (account.value === counterparty.value) return 'Source and destination must be different';
  } else if (type === 'credit_card_payment') {
    if (account.type === 'credit_card') return 'Pay a credit card from a cash or bank account';
    if (counterparty?.type !== 'credit_card') return 'Choose the credit card being paid';
  } else if (type === 'refund') {
    if (values.linkedTransactionId) {
      if (
        options.refundableTransactionIds.length > 0 &&
        !options.refundableTransactionIds.includes(values.linkedTransactionId)
      ) {
        return 'Choose the original expense for this refund';
      }
    } else {
      const category = options.categories.find((item) => item.value === values.categoryId);
      if (!category || category.type !== 'expense') return 'Choose a category';
    }
    if (!options.paymentMethods.includes(values.paymentMethod)) {
      return 'Choose a payment method';
    }
    if (
      !isAccountCompatibleWithPaymentMethod(
        account.type as AccountType,
        values.paymentMethod as PaymentMethod,
        type,
      )
    ) {
      return 'Choose an account compatible with the selected payment method';
    }
  }
  return null;
}

export function validateRepaymentForm(
  values: Record<string, string>,
  accountIds: string[],
  outstandingPaise: number,
  today: string,
): string | null {
  let amountPaise: number;
  try {
    amountPaise = parseRupeeInput(values.amount ?? '');
  } catch (error) {
    return error instanceof Error ? error.message : 'Enter a valid amount';
  }
  if (amountPaise > outstandingPaise) return 'Repayment cannot exceed the outstanding balance';
  if (!accountIds.includes(values.accountId)) return 'Choose an active cash or bank account';
  const localDate = parseFormDate(values.localDate);
  if (!localDate) return 'Enter a valid repayment date';
  if (isFutureLocalDate(localDate, today)) return 'Repayment dates cannot be in the future';
  return null;
}

export function validateAdditionalLoanAmountForm(
  values: Record<string, string>,
  accountIds: string[],
  today: string,
): string | null {
  try {
    parseRupeeInput(values.amount ?? '');
  } catch (error) {
    return error instanceof Error ? error.message : 'Enter a valid amount';
  }
  if (!accountIds.includes(values.accountId)) return 'Choose an active cash or bank account';
  const localDate = parseFormDate(values.localDate);
  if (!localDate) return 'Enter a valid additional amount date';
  if (isFutureLocalDate(localDate, today)) return 'Additional amount dates cannot be in the future';
  return null;
}

export function validateLoanSettlementForm(
  values: Record<string, string>,
  accountIds: string[],
  today: string,
): string | null {
  if (!accountIds.includes(values.accountId)) return 'Choose an active cash or bank account';
  const localDate = parseFormDate(values.localDate);
  if (!localDate) return 'Enter a valid settlement date';
  if (isFutureLocalDate(localDate, today)) return 'Settlement dates cannot be in the future';
  return null;
}

export function transactionFormOptionsFromFields(fields: FormField[]): TransactionFormOptions {
  return {
    accounts: fields.find((field) => field.key === 'accountId')?.options ?? [],
    categories: fields.find((field) => field.key === 'categoryId')?.options ?? [],
    refundableTransactionIds:
      fields
        .find((field) => field.key === 'linkedTransactionId')
        ?.options?.map((item) => item.value) ?? [],
    paymentMethods:
      fields.find((field) => field.key === 'paymentMethod')?.options?.map((item) => item.value) ??
      [],
  };
}
