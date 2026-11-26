import { normalizeInstitutionCode } from '../../../core/database/repositories/accounts';
import type { Account, PaymentMethod, TransactionType } from '../../../shared/types/domain';
import { isAccountCompatibleWithPaymentMethod } from '../../../shared/utils/validation';

export type SmsAccount = Pick<Account, 'id' | 'name' | 'type' | 'isArchived'> & {
  institutionCode?: string | null;
  lastFourDigits?: string | null;
};

export function normalizeMaskedLastFourDigits(maskedAccount: string | null): string | null {
  const digits = maskedAccount?.replace(/\D/g, '') ?? '';
  return digits.length >= 4 ? digits.slice(-4) : null;
}

export function suggestCreditCardAccountId(
  accounts: readonly SmsAccount[],
  maskedAccount: string | null,
  institutionCode: string | null = null,
): string | null {
  const activeCards = accounts.filter(
    (account) => account.type === 'credit_card' && !account.isArchived,
  );
  const normalizedCode = normalizeInstitutionCode(institutionCode);
  const scopedCards = normalizedCode
    ? activeCards.filter(
        (account) => normalizeInstitutionCode(account.institutionCode) === normalizedCode,
      )
    : activeCards;

  const lastFour = normalizeMaskedLastFourDigits(maskedAccount);
  if (lastFour) {
    const exactMatches = scopedCards.filter((account) => account.lastFourDigits === lastFour);
    if (exactMatches.length > 0) {
      return exactMatches.length === 1 ? exactMatches[0].id : null;
    }
    const nameMatches = scopedCards.filter(
      (account) =>
        !account.lastFourDigits && account.name.replace(/\D/g, '').endsWith(lastFour),
    );
    return nameMatches.length === 1 ? nameMatches[0].id : null;
  }
  return scopedCards.length === 1 ? scopedCards[0].id : null;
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
    institutionCode?: string | null;
    defaultAccountId?: string | null;
    defaultIncomeAccountId?: string | null;
    defaultExpenseAccountId?: string | null;
  },
): string | null {
  const active = accounts.filter((account) => !account.isArchived);
  if (
    input.paymentMethod === 'credit_card' &&
    (input.type === 'expense' || input.type === 'refund')
  ) {
    return suggestCreditCardAccountId(active, input.maskedAccount, input.institutionCode ?? null);
  }

  const eligible = active.filter(
    (account) =>
      account.type !== 'credit_card' &&
      isAccountCompatibleWithPaymentMethod(account.type, input.paymentMethod, input.type),
  );

  const normalizedCode = normalizeInstitutionCode(input.institutionCode);
  const lastFour = normalizeMaskedLastFourDigits(input.maskedAccount);

  if (normalizedCode) {
    const bankAccounts = eligible.filter(
      (account) => normalizeInstitutionCode(account.institutionCode) === normalizedCode,
    );
    if (lastFour) {
      const matches = bankAccounts.filter((account) => account.lastFourDigits === lastFour);
      return matches.length === 1 ? matches[0].id : null;
    }
    return bankAccounts.length === 1 ? bankAccounts[0].id : null;
  }

  const preferredId =
    input.defaultAccountId !== undefined
      ? input.defaultAccountId
      : input.type === 'income'
        ? input.defaultIncomeAccountId
        : input.defaultExpenseAccountId;
  if (preferredId) {
    return eligible.find((account) => account.id === preferredId)?.id ?? null;
  }
  return null;
}
