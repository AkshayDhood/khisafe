import type { Account } from '../../shared/types/domain';
import { normalizeInstitutionCode } from '../../core/database/repositories/accounts';
import type { ParsedGmailTransaction } from './gmailTransactionParser';

export type GmailAccountMatch = {
  accountId: string | null;
  counterpartyAccountId: string | null;
};

export function matchGmailTransactionAccounts(
  accounts: readonly Account[],
  transaction: ParsedGmailTransaction,
  searchableText: string,
): GmailAccountMatch {
  const active = accounts.filter((account) => !account.isArchived);
  const code = normalizeInstitutionCode(transaction.institutionCode);
  const search = searchableText.toLowerCase();

  if (transaction.type === 'transfer') {
    const bankReferences = transaction.maskedAccounts.filter(
      (reference) => reference.kind === 'bank',
    );
    return {
      accountId: matchAccount(active, search, bankReferences[0]?.lastFour ?? null, code, [
        'bank',
        'cash',
      ]),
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
    const cardReference = transaction.maskedAccounts.find(
      (reference) => reference.kind === 'card',
    );
    const bankReference = transaction.maskedAccounts.find(
      (reference) => reference.kind === 'bank',
    );
    return {
      accountId: matchAccount(
        active,
        search,
        bankReference?.lastFour ?? null,
        null,
        ['bank', 'cash'],
      ),
      counterpartyAccountId: matchAccount(
        active,
        search,
        cardReference?.lastFour ?? null,
        code,
        ['credit_card'],
      ),
    };
  }

  const allowedTypes =
    transaction.paymentMethod === 'credit_card'
      ? (['credit_card'] as const)
      : transaction.paymentMethod === 'cash'
        ? (['cash'] as const)
        : transaction.paymentMethod === 'upi' ||
            transaction.paymentMethod === 'debit_card' ||
            transaction.paymentMethod === 'bank_transfer'
          ? (['bank'] as const)
          : transaction.type === 'income'
            ? (['bank', 'cash'] as const)
            : (['bank', 'cash', 'credit_card'] as const);

  return {
    accountId: matchAccount(
      active,
      search,
      transaction.maskedAccounts[0]?.lastFour ?? null,
      code,
      allowedTypes,
    ),
    counterpartyAccountId: null,
  };
}

function matchAccount(
  accounts: readonly Account[],
  searchableText: string,
  lastFour: string | null,
  institutionCode: string | null,
  allowedTypes: readonly Account['type'][],
): string | null {
  let candidates = accounts.filter((account) => allowedTypes.includes(account.type));
  let hasEvidence = false;
  const matchesLastFour = (account: Account) =>
    account.lastFourDigits === lastFour ||
    (lastFour !== null && account.name.replace(/\D/g, '').endsWith(lastFour));
  const matchesInstitution = (account: Account) =>
    normalizeInstitutionCode(account.institutionCode) === institutionCode;

  if (lastFour && institutionCode) {
    const exactMatches = candidates.filter(
      (account) => matchesLastFour(account) && matchesInstitution(account),
    );
    if (exactMatches.length > 0) {
      return exactMatches.length === 1 ? exactMatches[0].id : null;
    }
  }

  const nameMatches = candidates.filter(
    (account) =>
      account.name.trim().length >= 3 &&
      containsPhrase(searchableText, account.name.trim()),
  );
  if (nameMatches.length > 0) {
    candidates = candidates.filter((account) => nameMatches.includes(account));
    hasEvidence = true;
  }

  if (lastFour) {
    const maskedMatches = candidates.filter(matchesLastFour);
    candidates = maskedMatches;
    hasEvidence = true;
  }

  if (institutionCode) {
    const codeMatches = candidates.filter(matchesInstitution);
    candidates = codeMatches;
    hasEvidence = true;
  }

  return hasEvidence && candidates.length === 1 ? candidates[0].id : null;
}

function containsPhrase(text: string, value: string): boolean {
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i').test(text);
}
