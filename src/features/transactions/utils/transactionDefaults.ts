import type {
  Account,
  Category,
  LedgerTransaction,
  PaymentMethod,
  TransactionType,
} from '../../../shared/types/domain';
import { isAccountCompatibleWithPaymentMethod } from '../../../shared/utils/validation';

type TransactionDefaults = {
  type: TransactionType;
  categoryId: string;
  accountId: string;
  paymentMethod: PaymentMethod;
};

function mostFrequent<T extends string>(values: T[], allowed: Set<T>, fallback: T): T {
  const counts = new Map<T, number>();
  for (const value of values) {
    if (allowed.has(value)) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return [...counts].sort((left, right) => right[1] - left[1])[0]?.[0] ?? fallback;
}

export function resolveAccountForPaymentMethod(input: {
  accounts: readonly Account[];
  transactionType: TransactionType;
  paymentMethod: PaymentMethod | null | undefined;
  defaultAccountId: string | null;
  defaultCreditCardId?: string | null;
  lastUsedAccountsByPaymentMethod?: Partial<Record<PaymentMethod, string | null>>;
}): string {
  const activeAccounts = input.accounts.filter((account) => !account.isArchived);

  if (input.transactionType === 'transfer' || input.transactionType === 'credit_card_payment') {
    const defaultAcc = input.defaultAccountId
      ? activeAccounts.find(
          (account) => account.id === input.defaultAccountId && account.type !== 'credit_card',
        )
      : undefined;
    return defaultAcc?.id ?? '';
  }

  const lastUsedId = input.paymentMethod
    ? input.lastUsedAccountsByPaymentMethod?.[input.paymentMethod]
    : null;
  if (lastUsedId) {
    const lastUsed = activeAccounts.find(
      (account) =>
        account.id === lastUsedId &&
        isAccountCompatibleWithPaymentMethod(
          account.type,
          input.paymentMethod,
          input.transactionType,
        ),
    );
    if (lastUsed) {
      return lastUsed.id;
    }
  }

  if (input.paymentMethod === 'credit_card' && input.defaultCreditCardId) {
    const defaultCard = activeAccounts.find(
      (account) =>
        account.id === input.defaultCreditCardId &&
        account.type === 'credit_card' &&
        isAccountCompatibleWithPaymentMethod(
          account.type,
          input.paymentMethod,
          input.transactionType,
        ),
    );
    if (defaultCard) {
      return defaultCard.id;
    }
  }

  if (input.defaultAccountId) {
    const defaultAccount = activeAccounts.find(
      (account) =>
        account.id === input.defaultAccountId &&
        isAccountCompatibleWithPaymentMethod(
          account.type,
          input.paymentMethod,
          input.transactionType,
        ),
    );
    if (defaultAccount) {
      return defaultAccount.id;
    }
  }

  return '';
}

export function getTransactionDefaults(input: {
  transactions: LedgerTransaction[];
  categories: Category[];
  accounts: Account[];
  defaultAccountId: string | null;
  defaultCreditCardId?: string | null;
  lastUsedAccountsByPaymentMethod?: Partial<Record<PaymentMethod, string | null>>;
}): TransactionDefaults {
  const types = new Set<TransactionType>([
    'income',
    'expense',
    'transfer',
    'credit_card_payment',
    'refund',
  ]);
  const type = mostFrequent(
    input.transactions.map((transaction) => transaction.type),
    types,
    'expense',
  );
  const categoryKind =
    type === 'income' ? 'income' : type === 'expense' || type === 'refund' ? 'expense' : null;
  const categories = input.categories.filter(
    (category) => !category.isArchived && category.kind === categoryKind,
  );
  const categoryId = mostFrequent(
    input.transactions
      .filter((transaction) => transaction.type === type && transaction.categoryId)
      .map((transaction) => transaction.categoryId!),
    new Set(categories.map((category) => category.id)),
    categories[0]?.id ?? '',
  );

  const activeAccounts = input.accounts.filter((account) => !account.isArchived);
  const methods = new Set<PaymentMethod>(
    type === 'income'
      ? ['cash', 'upi', 'debit_card', 'bank_transfer', 'other']
      : ['cash', 'upi', 'debit_card', 'credit_card', 'bank_transfer', 'other'],
  );

  const defaultAccount = input.defaultAccountId
    ? activeAccounts.find((account) => account.id === input.defaultAccountId)
    : undefined;
  const fallbackMethod: PaymentMethod =
    defaultAccount?.type === 'credit_card' && type !== 'income'
      ? 'credit_card'
      : defaultAccount?.type === 'cash'
        ? 'cash'
        : activeAccounts.some((account) => account.type === 'bank')
          ? 'upi'
          : activeAccounts.some((account) => account.type === 'cash')
            ? 'cash'
            : 'upi';

  const paymentMethod = mostFrequent(
    input.transactions
      .filter((transaction) => transaction.type === type && transaction.paymentMethod)
      .map((transaction) => transaction.paymentMethod!),
    methods,
    fallbackMethod,
  );

  const accountId = resolveAccountForPaymentMethod({
    accounts: activeAccounts,
    transactionType: type,
    paymentMethod,
    defaultAccountId: input.defaultAccountId,
    defaultCreditCardId: input.defaultCreditCardId,
    lastUsedAccountsByPaymentMethod: input.lastUsedAccountsByPaymentMethod,
  });

  return { type, categoryId, accountId, paymentMethod };
}

export function getRecurringTransactionDefaults(accounts: readonly Account[]): {
  accountId: string;
  paymentMethod: PaymentMethod;
} {
  const activeAccounts = accounts.filter((account) => !account.isArchived);
  const bankAccount = activeAccounts.find((account) => account.type === 'bank');
  if (bankAccount) {
    return { accountId: bankAccount.id, paymentMethod: 'bank_transfer' };
  }
  const cashAccount = activeAccounts.find((account) => account.type === 'cash');
  if (cashAccount) {
    return { accountId: cashAccount.id, paymentMethod: 'cash' };
  }
  const cardAccount = activeAccounts.find((account) => account.type === 'credit_card');
  if (cardAccount) {
    return { accountId: cardAccount.id, paymentMethod: 'credit_card' };
  }
  return { accountId: '', paymentMethod: 'cash' };
}
