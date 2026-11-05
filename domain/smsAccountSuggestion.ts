import type { Account } from './types';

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
