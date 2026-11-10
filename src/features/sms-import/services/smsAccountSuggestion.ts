import type { Account, PaymentMethod, TransactionType } from '../../../shared/types/domain';

type SmsAccount = Pick<Account, 'id' | 'name' | 'type' | 'isArchived'>;

export function suggestCreditCardAccountId(
  accounts: readonly SmsAccount[],
  maskedAccount: string | null,
): string | null {
  const cards = accounts.filter((account) => account.type === 'credit_card' && !account.isArchived);
  const digits = maskedAccount?.replace(/\D/g, '') ?? '';
  if (digits.length >= 2) {
    const suffix = digits.slice(-4);
    const matches = cards.filter((account) => account.name.replace(/\D/g, '').endsWith(suffix));
    return matches.length === 1 ? matches[0].id : null;
  }
  return cards.length === 1 ? cards[0].id : null;
}

export function detectSmsPaymentMethod(text: string): PaymentMethod {
  if (/\bcredit\s+card\b/i.test(text)) return 'credit_card';
  if (/\bdebit\s+card\b/i.test(text)) return 'debit_card';
  if (/\bupi\b/i.test(text)) return 'upi';
  if (/\b(?:neft|imps|rtgs|bank\s+transfer)\b/i.test(text)) return 'bank_transfer';
  return 'other';
}

export function suggestSmsAccountId(
  accounts: readonly SmsAccount[],
  input: {
    type: TransactionType;
    paymentMethod: PaymentMethod | null;
    maskedAccount: string | null;
    defaultIncomeAccountId: string | null;
    defaultExpenseAccountId: string | null;
  },
): string | null {
  const active = accounts.filter((account) => !account.isArchived);
  if (
    input.paymentMethod === 'credit_card' &&
    (input.type === 'expense' || input.type === 'refund')
  ) {
    return suggestCreditCardAccountId(active, input.maskedAccount);
  }
  const preferredId =
    input.type === 'income' ? input.defaultIncomeAccountId : input.defaultExpenseAccountId;
  return (
    active.find((account) => account.id === preferredId && account.type !== 'credit_card')?.id ??
    active.find((account) => account.type !== 'credit_card')?.id ??
    null
  );
}
