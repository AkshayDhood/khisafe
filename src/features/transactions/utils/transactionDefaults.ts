import type {
  Account,
  Category,
  LedgerTransaction,
  PaymentMethod,
  TransactionType,
} from '../../../shared/types/domain';

export type TransactionDefaults = {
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

export function getTransactionDefaults(input: {
  transactions: LedgerTransaction[];
  categories: Category[];
  accounts: Account[];
  defaultExpenseAccountId: string | null;
  defaultIncomeAccountId?: string | null;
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

  const eligibleAccounts = input.accounts.filter((account) => {
    if (account.isArchived) return false;
    return type === 'expense' ? true : account.type !== 'credit_card';
  });
  const preferredAccountId =
    type === 'income' ? input.defaultIncomeAccountId : input.defaultExpenseAccountId;
  const selectedDefault = preferredAccountId
    ? eligibleAccounts.find((account) => account.id === preferredAccountId)?.id
    : undefined;
  const fallbackAccount =
    selectedDefault ??
    eligibleAccounts.find((account) => account.type === 'cash')?.id ??
    eligibleAccounts[0]?.id ??
    '';
  const accountId = mostFrequent(
    input.transactions
      .filter((transaction) => transaction.type === type && transaction.accountId)
      .map((transaction) => transaction.accountId!),
    new Set(eligibleAccounts.map((account) => account.id)),
    fallbackAccount,
  );

  const methods = new Set<PaymentMethod>([
    'cash',
    'upi',
    'debit_card',
    'credit_card',
    'bank_transfer',
    'other',
  ]);
  const account = eligibleAccounts.find((candidate) => candidate.id === accountId);
  const fallbackMethod: PaymentMethod =
    type === 'expense' && account?.type === 'credit_card'
      ? 'credit_card'
      : account?.type === 'cash'
        ? 'cash'
        : 'bank_transfer';
  const paymentMethod = mostFrequent(
    input.transactions
      .filter((transaction) => transaction.type === type && transaction.paymentMethod)
      .map((transaction) => transaction.paymentMethod!),
    methods,
    fallbackMethod,
  );
  return { type, categoryId, accountId, paymentMethod };
}
