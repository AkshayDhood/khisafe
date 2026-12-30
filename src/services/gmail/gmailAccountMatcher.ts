import type { Account } from '../../shared/types/domain';
import {
  matchBankAccount,
  matchCreditCardAccount,
  normalizeMatchInstitutionCode,
} from '../../shared/utils/accountMatcher';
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
 * Matches parsed Gmail transactions against active accounts configured in Khisafe
 * using the shared SMS + Gmail account and credit-card matching strategy.
 */
export function matchGmailTransactionAccounts(
  accounts: readonly Account[],
  transaction: ParsedGmailTransaction,
  searchableText: string,
  options: GmailAccountMatchOptions = {},
): GmailAccountMatch {
  const active = accounts.filter((account) => !account.isArchived);
  const code = normalizeMatchInstitutionCode(transaction.institutionCode);
  const productHints = getInstitutionCardProductHints(code);

  if (transaction.type === 'transfer') {
    const bankReferences = transaction.maskedAccounts.filter(
      (reference) => reference.kind === 'bank',
    );
    return {
      accountId: matchBankAccount({
        accounts: active,
        allowedTypes: ['bank', 'cash'],
        maskedAccount: bankReferences[0]?.lastFour ?? null,
        institutionCode: code,
        matchText: searchableText,
        defaultAccountId: options.defaultAccountId ?? null,
        allowDefaultBankFallback: true,
      }).accountId,
      counterpartyAccountId: matchBankAccount({
        accounts: active,
        allowedTypes: ['bank', 'cash'],
        maskedAccount: bankReferences[1]?.lastFour ?? null,
        institutionCode: null,
        matchText: searchableText,
        allowDefaultBankFallback: false,
      }).accountId,
    };
  }

  if (transaction.type === 'credit_card_payment') {
    const cardReference = transaction.maskedAccounts.find((reference) => reference.kind === 'card');
    const bankReference = transaction.maskedAccounts.find((reference) => reference.kind === 'bank');
    return {
      accountId: matchBankAccount({
        accounts: active,
        allowedTypes: ['bank', 'cash'],
        maskedAccount: bankReference?.lastFour ?? null,
        institutionCode: null,
        matchText: searchableText,
        defaultAccountId: options.defaultAccountId ?? null,
        allowDefaultBankFallback: true,
      }).accountId,
      counterpartyAccountId: matchCreditCardAccount({
        accounts: active,
        maskedAccount: cardReference?.lastFour ?? null,
        institutionCode: code,
        matchText: searchableText,
        productHint: transaction.cardProductHint ?? null,
        productHints,
        defaultCreditCardId: options.defaultCreditCardId ?? null,
      }).accountId,
    };
  }

  const hasExplicitCardRef =
    transaction.paymentMethod !== 'debit_card' &&
    transaction.maskedAccounts.some((ref) => ref.kind === 'card');

  if (transaction.paymentMethod === 'credit_card' || hasExplicitCardRef) {
    const cardRef =
      transaction.maskedAccounts.find((ref) => ref.kind === 'card') ??
      transaction.maskedAccounts[0];
    return {
      accountId: matchCreditCardAccount({
        accounts: active,
        maskedAccount: cardRef?.lastFour ?? transaction.maskedAccount,
        institutionCode: code,
        matchText: searchableText,
        productHint: transaction.cardProductHint ?? null,
        productHints,
        defaultCreditCardId: options.defaultCreditCardId ?? null,
      }).accountId,
      counterpartyAccountId: null,
    };
  }

  const allowedTypes: readonly Account['type'][] =
    transaction.paymentMethod === 'cash'
      ? ['cash']
      : transaction.paymentMethod === 'upi' ||
          transaction.paymentMethod === 'debit_card' ||
          transaction.paymentMethod === 'bank_transfer'
        ? ['bank']
        : ['bank', 'cash'];

  const primaryRef =
    transaction.maskedAccounts.find((ref) => ref.kind === 'bank') ?? transaction.maskedAccounts[0];

  return {
    accountId: matchBankAccount({
      accounts: active,
      allowedTypes,
      maskedAccount: primaryRef?.lastFour ?? transaction.maskedAccount,
      institutionCode: code,
      matchText: searchableText,
      defaultAccountId: options.defaultAccountId ?? null,
      allowDefaultBankFallback: allowedTypes.includes('bank'),
    }).accountId,
    counterpartyAccountId: null,
  };
}
