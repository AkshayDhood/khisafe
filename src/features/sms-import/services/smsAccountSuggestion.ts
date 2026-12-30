import {
  matchBankAccount,
  matchCreditCardAccount,
  normalizeLastFourDigits,
} from '../../../shared/utils/accountMatcher';
import type { Account, PaymentMethod, TransactionType } from '../../../shared/types/domain';
import { isAccountCompatibleWithPaymentMethod } from '../../../shared/utils/validation';

export type SmsAccount = Pick<Account, 'id' | 'name' | 'type' | 'isArchived'> & {
  institutionCode?: string | null;
  lastFourDigits?: string | null;
};

export function normalizeMaskedLastFourDigits(maskedAccount: string | null): string | null {
  return normalizeLastFourDigits(maskedAccount);
}

export function suggestCreditCardAccountId(
  accounts: readonly SmsAccount[],
  maskedAccount: string | null,
  institutionCode: string | null = null,
  matchText: string | null = null,
  defaultCreditCardId: string | null = null,
): string | null {
  return matchCreditCardAccount({
    accounts,
    maskedAccount,
    institutionCode,
    matchText,
    defaultCreditCardId,
  }).accountId;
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
    matchText?: string | null;
    defaultAccountId?: string | null;
    defaultCreditCardId?: string | null;
  },
): string | null {
  const active = accounts.filter((account) => !account.isArchived);
  if (
    input.paymentMethod === 'credit_card' &&
    (input.type === 'expense' || input.type === 'refund')
  ) {
    return matchCreditCardAccount({
      accounts: active,
      maskedAccount: input.maskedAccount,
      institutionCode: input.institutionCode ?? null,
      matchText: input.matchText ?? null,
      defaultCreditCardId: input.defaultCreditCardId ?? null,
    }).accountId;
  }

  const eligible = active.filter(
    (account) =>
      account.type !== 'credit_card' &&
      isAccountCompatibleWithPaymentMethod(account.type, input.paymentMethod, input.type),
  );
  const allowedTypes = [...new Set(eligible.map((account) => account.type))];

  return matchBankAccount({
    accounts: eligible,
    allowedTypes,
    maskedAccount: input.maskedAccount,
    institutionCode: input.institutionCode ?? null,
    matchText: input.matchText ?? null,
    defaultAccountId: input.defaultAccountId ?? null,
    allowDefaultBankFallback: allowedTypes.includes('bank'),
  }).accountId;
}
