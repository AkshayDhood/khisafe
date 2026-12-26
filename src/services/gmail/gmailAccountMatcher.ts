import type { Account } from '../../shared/types/domain';
import { normalizeInstitutionCode } from '../../core/database/repositories/accounts';
import { normalizeMaskedLastFourDigits } from '../../features/sms-import/services/smsAccountSuggestion';
import { getInstitutionCardProductHints } from './gmailBankRegistry';
import type { ParsedGmailTransaction } from './gmailTransactionParser';

export type GmailAccountMatch = {
  accountId: string | null;
  counterpartyAccountId: string | null;
};

export type GmailAccountMatchOptions = {
  defaultAccountId?: string | null;
  defaultCreditCardId?: string | null;
};

/**
 * Matches parsed Gmail transactions against active accounts configured in Khisafe.
 *
 * Priority:
 *  1. Exact bank/institution identification
 *  2. Exact account/card last four digits
 *  3. Account or card type (`credit_card` is NEVER matched to a `bank` account)
 *  4. Sender and transaction context (card product / account name hints)
 *  5. Configured default bank account fallback (bank transactions only; never Cash or credit cards)
 */
export function matchGmailTransactionAccounts(
  accounts: readonly Account[],
  transaction: ParsedGmailTransaction,
  searchableText: string,
  options: GmailAccountMatchOptions = {},
): GmailAccountMatch {
  const active = accounts.filter((account) => !account.isArchived);
  const code = normalizeInstitutionCode(transaction.institutionCode);
  const search = searchableText.toLowerCase();

  if (transaction.type === 'transfer') {
    const bankReferences = transaction.maskedAccounts.filter(
      (reference) => reference.kind === 'bank',
    );
    const primaryLastFour = normalizeMaskedLastFourDigits(bankReferences[0]?.lastFour ?? null);
    return {
      accountId:
        matchAccount(active, search, bankReferences[0]?.lastFour ?? null, code, ['bank', 'cash']) ??
        resolveDefaultBankAccountId(active, options.defaultAccountId, code, primaryLastFour),
      counterpartyAccountId: matchAccount(
        active,
        search,
        bankReferences[1]?.lastFour ?? null,
        null,
        ['bank', 'cash'],
      ),
    };
  }

  if (transaction.type === 'credit_card_payment') {
    const cardReference = transaction.maskedAccounts.find((reference) => reference.kind === 'card');
    const bankReference = transaction.maskedAccounts.find((reference) => reference.kind === 'bank');
    const bankLastFour = normalizeMaskedLastFourDigits(bankReference?.lastFour ?? null);
    const cardLastFour = normalizeMaskedLastFourDigits(cardReference?.lastFour ?? null);
    return {
      accountId:
        matchAccount(active, search, bankReference?.lastFour ?? null, null, ['bank', 'cash']) ??
        resolveDefaultBankAccountId(active, options.defaultAccountId, null, bankLastFour),
      counterpartyAccountId:
        matchAccount(
          active,
          search,
          cardReference?.lastFour ?? null,
          code,
          ['credit_card'],
          transaction.cardProductHint ?? null,
        ) ?? resolveDefaultCreditCardId(active, options.defaultCreditCardId, code, cardLastFour),
    };
  }

  const hasExplicitCardRef =
    transaction.paymentMethod !== 'debit_card' &&
    transaction.maskedAccounts.some((ref) => ref.kind === 'card');
  const allowedTypes: readonly Account['type'][] =
    transaction.paymentMethod === 'credit_card' || hasExplicitCardRef
      ? ['credit_card']
      : transaction.paymentMethod === 'cash'
        ? ['cash']
        : transaction.paymentMethod === 'upi' ||
            transaction.paymentMethod === 'debit_card' ||
            transaction.paymentMethod === 'bank_transfer'
          ? ['bank']
          : transaction.type === 'income'
            ? ['bank', 'cash']
            : ['bank', 'cash', 'credit_card'];

  const primaryRef =
    (allowedTypes.length === 1 && allowedTypes[0] === 'credit_card'
      ? transaction.maskedAccounts.find((ref) => ref.kind === 'card')
      : transaction.maskedAccounts.find((ref) => ref.kind === 'bank')) ??
    transaction.maskedAccounts[0];

  const primaryLastFour = normalizeMaskedLastFourDigits(
    primaryRef?.lastFour ?? transaction.maskedAccount,
  );

  const matchedAccountId = matchAccount(
    active,
    search,
    primaryLastFour,
    code,
    allowedTypes,
    transaction.cardProductHint ?? null,
  );
  const canUseDefaultBankFallback = allowedTypes.includes('bank');
  const canUseDefaultCardFallback = allowedTypes.length === 1 && allowedTypes[0] === 'credit_card';

  return {
    accountId:
      matchedAccountId ??
      (canUseDefaultCardFallback
        ? resolveDefaultCreditCardId(active, options.defaultCreditCardId, code, primaryLastFour)
        : canUseDefaultBankFallback
          ? resolveDefaultBankAccountId(active, options.defaultAccountId, code, primaryLastFour)
          : null),
    counterpartyAccountId: null,
  };
}

function getAccountLastFour(account: Account): string | null {
  if (account.lastFourDigits) {
    const digits = account.lastFourDigits.replace(/\D/g, '');
    return digits.length >= 4 ? digits.slice(-4) : null;
  }
  const nameDigits = account.name.replace(/\D/g, '');
  return nameDigits.length >= 4 ? nameDigits.slice(-4) : null;
}

function isCompatibleDefaultAccount(
  candidate: Account,
  expectedType: 'bank' | 'credit_card',
  institutionCode: string | null,
  lastFour: string | null,
): boolean {
  if (candidate.isArchived || candidate.type !== expectedType) return false;
  const candidateInst = normalizeInstitutionCode(candidate.institutionCode);
  if (institutionCode && (!candidateInst || institutionCode !== candidateInst)) {
    return false;
  }
  const candidateLastFour = getAccountLastFour(candidate);
  if (lastFour && (!candidateLastFour || lastFour !== candidateLastFour)) {
    return false;
  }
  return true;
}

function resolveDefaultBankAccountId(
  activeAccounts: readonly Account[],
  defaultAccountId: string | null | undefined,
  institutionCode: string | null,
  lastFour: string | null,
): string | null {
  const id = defaultAccountId?.trim();
  if (!id) return null;
  const candidate = activeAccounts.find((account) => account.id === id);
  return candidate && isCompatibleDefaultAccount(candidate, 'bank', institutionCode, lastFour)
    ? candidate.id
    : null;
}

function resolveDefaultCreditCardId(
  activeAccounts: readonly Account[],
  defaultCreditCardId: string | null | undefined,
  institutionCode: string | null,
  lastFour: string | null,
): string | null {
  const id = defaultCreditCardId?.trim();
  if (!id) return null;
  const candidate = activeAccounts.find((account) => account.id === id);
  return candidate &&
    isCompatibleDefaultAccount(candidate, 'credit_card', institutionCode, lastFour)
    ? candidate.id
    : null;
}

function matchAccount(
  accounts: readonly Account[],
  searchableText: string,
  lastFour: string | null,
  institutionCode: string | null,
  allowedTypes: readonly Account['type'][],
  cardProductHint: string | null = null,
): string | null {
  let candidates = accounts.filter((account) => allowedTypes.includes(account.type));
  if (candidates.length === 0) return null;

  const matchesLastFour = (account: Account) =>
    account.lastFourDigits === lastFour ||
    (lastFour !== null && account.name.replace(/\D/g, '').endsWith(lastFour));
  const matchesInstitution = (account: Account) =>
    institutionCode !== null &&
    normalizeInstitutionCode(account.institutionCode) === institutionCode;

  // Priority 1 + 2: exact institution + exact last four digits within allowed account type.
  if (lastFour && institutionCode) {
    const exactMatches = candidates.filter(
      (account) => matchesLastFour(account) && matchesInstitution(account),
    );
    if (exactMatches.length === 1) return exactMatches[0].id;
    if (exactMatches.length > 1) {
      const refined = refineByContext(
        exactMatches,
        searchableText,
        cardProductHint,
        institutionCode,
      );
      return refined.length === 1 ? refined[0].id : null;
    }
  }

  let hasEvidence = false;

  // Priority 2: exact last four digits within allowed account type.
  if (lastFour) {
    const maskedMatches = candidates.filter(matchesLastFour);
    if (maskedMatches.length === 1) return maskedMatches[0].id;
    if (maskedMatches.length > 0) {
      candidates = maskedMatches;
      hasEvidence = true;
    } else if (institutionCode) {
      // Do not fall back to a different account of the same bank when explicit lastFour disagrees.
      return null;
    }
  }

  // Priority 1: institution code match within allowed account type.
  if (institutionCode) {
    const codeMatches = candidates.filter(matchesInstitution);
    if (codeMatches.length > 0) {
      candidates = codeMatches;
      hasEvidence = true;
    }
  }

  // Priority 4: context match (explicit account name or card product hint).
  const contextMatches = refineByContext(
    candidates,
    searchableText,
    cardProductHint,
    institutionCode,
  );
  if (contextMatches.length > 0 && contextMatches.length < candidates.length) {
    candidates = [...contextMatches];
    hasEvidence = true;
  }

  return hasEvidence && candidates.length === 1 ? candidates[0].id : null;
}

function refineByContext(
  candidates: readonly Account[],
  searchableText: string,
  cardProductHint: string | null,
  institutionCode: string | null,
): readonly Account[] {
  const byName = candidates.filter(
    (account) =>
      account.name.trim().length >= 3 && containsPhrase(searchableText, account.name.trim()),
  );
  if (byName.length > 0) return byName;

  if (cardProductHint?.trim()) {
    const normalizedHint = cardProductHint.trim().toLowerCase();
    const byHint = candidates.filter((account) =>
      account.name.toLowerCase().includes(normalizedHint),
    );
    if (byHint.length > 0) return byHint;
  }

  const productHints = getInstitutionCardProductHints(institutionCode);
  const mentionedHints = productHints.filter((hint) => containsPhrase(searchableText, hint));
  if (mentionedHints.length > 0) {
    const byProduct = candidates.filter((account) =>
      mentionedHints.some((hint) => account.name.toLowerCase().includes(hint)),
    );
    if (byProduct.length > 0) return byProduct;
  }

  return candidates;
}

function containsPhrase(text: string, value: string): boolean {
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i').test(text);
}
