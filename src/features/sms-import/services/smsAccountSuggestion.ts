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

const GENERIC_CARD_NAME_TOKENS = new Set([
  'credit',
  'card',
  'bank',
  'account',
  'acct',
  'the',
  'my',
  'hdfc',
  'icici',
  'sbi',
  'axis',
  'kotak',
  'pnb',
  'bob',
  'canara',
  'union',
  'idfc',
  'first',
  'mahindra',
  'india',
  'of',
  'state',
  'ltd',
  'limited',
  'ending',
  'no',
  'num',
  'xx',
  'xxx',
  'xxxx',
]);

function matchesAccountLastFour(account: SmsAccount, lastFour: string): boolean {
  if (account.lastFourDigits === lastFour) return true;
  if (!account.lastFourDigits) {
    return account.name.replace(/\D/g, '').endsWith(lastFour);
  }
  return false;
}

function tokenizeNormalized(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 0);
}

function cardNameTokens(cardName: string): string[] {
  return tokenizeNormalized(cardName).filter(
    (token) => token.length >= 3 && !/^\d+$/.test(token) && !GENERIC_CARD_NAME_TOKENS.has(token),
  );
}

function containsTokenPhrase(normalizedText: string, phrase: string): boolean {
  if (!phrase) return false;
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i').test(normalizedText);
}

function scoreCardNameMatch(cardName: string, matchText: string): number {
  const tokens = cardNameTokens(cardName);
  if (tokens.length === 0) return 0;
  const normalizedText = ` ${tokenizeNormalized(matchText).join(' ')} `;
  const fullPhrase = tokens.join(' ');
  const matchedTokens = tokens.filter((token) => containsTokenPhrase(normalizedText, token));
  if (matchedTokens.length === 0) return 0;
  const phraseBonus = tokens.length > 1 && containsTokenPhrase(normalizedText, fullPhrase) ? 10 : 0;
  return matchedTokens.length + phraseBonus;
}

function findUniqueCardByName(
  cards: readonly SmsAccount[],
  matchText: string | null | undefined,
  institutionCode: string | null,
): string | null {
  const text = matchText?.trim();
  if (!text) return null;

  const scored = cards
    .map((card) => ({
      card,
      score: scoreCardNameMatch(card.name, text),
      sameInstitution:
        institutionCode !== null &&
        normalizeInstitutionCode(card.institutionCode) === institutionCode,
    }))
    .filter((entry) => entry.score > 0);

  if (scored.length === 0) return null;

  const topScore = Math.max(...scored.map((entry) => entry.score));
  const best = scored.filter((entry) => entry.score === topScore);
  if (best.length === 1) return best[0].card.id;

  if (institutionCode !== null) {
    const scopedBest = best.filter((entry) => entry.sameInstitution);
    if (scopedBest.length === 1) return scopedBest[0].card.id;
  }
  return null;
}

export function suggestCreditCardAccountId(
  accounts: readonly SmsAccount[],
  maskedAccount: string | null,
  institutionCode: string | null = null,
  matchText: string | null = null,
  defaultCreditCardId: string | null = null,
): string | null {
  const activeCards = accounts.filter(
    (account) => account.type === 'credit_card' && !account.isArchived,
  );
  if (activeCards.length === 0) return null;

  const normalizedCode = normalizeInstitutionCode(institutionCode);
  const lastFour = normalizeMaskedLastFourDigits(maskedAccount);
  const fallbackDefaultCardId = resolveDefaultCreditCardId(
    activeCards,
    defaultCreditCardId,
    normalizedCode,
    lastFour,
  );
  const scopedCards = normalizedCode
    ? activeCards.filter(
        (account) => normalizeInstitutionCode(account.institutionCode) === normalizedCode,
      )
    : activeCards;

  // 1. Explicit saved credit card name/product match (e.g., Pixel / Pixel Play / Coral).
  //    Takes priority over institution/last-four so a conflicting last-four cannot override
  //    an unambiguous explicit product-name match.
  if (matchText?.trim()) {
    const byName = findUniqueCardByName(activeCards, matchText, normalizedCode);
    if (byName) return byName;
  }

  // 2. Institution + last-four match (when product-name matching is absent or ambiguous).
  if (lastFour && normalizedCode) {
    const exactMatches = scopedCards.filter((account) => matchesAccountLastFour(account, lastFour));
    if (exactMatches.length === 1) return exactMatches[0].id;
    if (exactMatches.length > 1) {
      const refined = findUniqueCardByName(exactMatches, matchText, normalizedCode);
      if (refined) return refined;
    }
  }

  // 3. Last-four match within scoped cards, then all saved cards if institutionCode missed.
  if (lastFour) {
    const exactMatches = scopedCards.filter((account) => account.lastFourDigits === lastFour);
    if (exactMatches.length > 0) {
      return exactMatches.length === 1 ? exactMatches[0].id : fallbackDefaultCardId;
    }
    const nameDigitMatches = scopedCards.filter(
      (account) => !account.lastFourDigits && account.name.replace(/\D/g, '').endsWith(lastFour),
    );
    if (nameDigitMatches.length === 1) return nameDigitMatches[0].id;
    if (normalizedCode) {
      const anyCardMatches = activeCards.filter((account) =>
        matchesAccountLastFour(account, lastFour),
      );
      if (anyCardMatches.length === 1) return anyCardMatches[0].id;
    }
    return fallbackDefaultCardId;
  }

  // 4. Unique card matching institution code (or sole saved card when unscoped).
  if (scopedCards.length === 1) return scopedCards[0].id;
  return fallbackDefaultCardId;
}

function getAccountLastFour(account: SmsAccount): string | null {
  if (account.lastFourDigits) {
    const digits = account.lastFourDigits.replace(/\D/g, '');
    return digits.length >= 4 ? digits.slice(-4) : null;
  }
  const nameDigits = account.name.replace(/\D/g, '');
  return nameDigits.length >= 4 ? nameDigits.slice(-4) : null;
}

function isCompatibleDefaultAccount(
  candidate: SmsAccount,
  expectedType: 'bank' | 'credit_card',
  normalizedInstitutionCode: string | null,
  lastFour: string | null,
): boolean {
  if (candidate.isArchived || candidate.type !== expectedType) return false;
  const candidateInst = normalizeInstitutionCode(candidate.institutionCode);
  if (
    normalizedInstitutionCode &&
    (!candidateInst || normalizedInstitutionCode !== candidateInst)
  ) {
    return false;
  }
  const candidateLastFour = getAccountLastFour(candidate);
  if (lastFour && (!candidateLastFour || lastFour !== candidateLastFour)) {
    return false;
  }
  return true;
}

function resolveDefaultBankAccountId(
  accounts: readonly SmsAccount[],
  defaultAccountId: string | null | undefined,
  normalizedInstitutionCode: string | null,
  lastFour: string | null,
): string | null {
  const id = defaultAccountId?.trim();
  if (!id) return null;
  const candidate = accounts.find((account) => !account.isArchived && account.id === id);
  return candidate &&
    isCompatibleDefaultAccount(candidate, 'bank', normalizedInstitutionCode, lastFour)
    ? candidate.id
    : null;
}

function resolveDefaultCreditCardId(
  accounts: readonly SmsAccount[],
  defaultCreditCardId: string | null | undefined,
  normalizedInstitutionCode: string | null,
  lastFour: string | null,
): string | null {
  const id = defaultCreditCardId?.trim();
  if (!id) return null;
  const candidate = accounts.find((account) => !account.isArchived && account.id === id);
  return candidate &&
    isCompatibleDefaultAccount(candidate, 'credit_card', normalizedInstitutionCode, lastFour)
    ? candidate.id
    : null;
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
    return suggestCreditCardAccountId(
      active,
      input.maskedAccount,
      input.institutionCode ?? null,
      input.matchText ?? null,
      input.defaultCreditCardId ?? null,
    );
  }

  const eligible = active.filter(
    (account) =>
      account.type !== 'credit_card' &&
      isAccountCompatibleWithPaymentMethod(account.type, input.paymentMethod, input.type),
  );
  const normalizedCode = normalizeInstitutionCode(input.institutionCode);
  const lastFour = normalizeMaskedLastFourDigits(input.maskedAccount);
  const fallbackBankAccountId = resolveDefaultBankAccountId(
    eligible,
    input.defaultAccountId,
    normalizedCode,
    lastFour,
  );

  if (normalizedCode) {
    const bankAccounts = eligible.filter(
      (account) => normalizeInstitutionCode(account.institutionCode) === normalizedCode,
    );
    if (lastFour) {
      const matches = bankAccounts.filter((account) => matchesAccountLastFour(account, lastFour));
      if (matches.length === 1) return matches[0].id;
      return fallbackBankAccountId;
    }
    if (bankAccounts.length === 1) return bankAccounts[0].id;
    return fallbackBankAccountId;
  }

  if (lastFour) {
    const bankMatches = eligible.filter((account) => matchesAccountLastFour(account, lastFour));
    if (bankMatches.length === 1) return bankMatches[0].id;
  }

  return fallbackBankAccountId;
}
