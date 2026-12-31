import type { Account, AccountType } from '../types/domain';

export type MatchableAccount = Pick<Account, 'id' | 'name' | 'type' | 'isArchived'> & {
  institutionCode?: string | null;
  lastFourDigits?: string | null;
};

export type AccountMatchStatus = 'matched' | 'ambiguous' | 'conflicting' | 'unresolved';

export type AccountMatchReason =
  | 'institution_and_last_four'
  | 'last_four'
  | 'institution_and_product_name'
  | 'product_name'
  | 'institution_unique'
  | 'default_fallback'
  | 'context_name'
  | 'no_candidates'
  | 'ambiguous'
  | 'conflicting_identity'
  | 'unresolved';

export type AccountMatchResult = {
  accountId: string | null;
  status: AccountMatchStatus;
  reason: AccountMatchReason;
  usedFallback: boolean;
};

export type CreditCardMatchInput = {
  accounts: readonly MatchableAccount[];
  maskedAccount: string | null;
  institutionCode?: string | null;
  matchText?: string | null;
  productHint?: string | null;
  productHints?: readonly string[];
  defaultCreditCardId?: string | null;
};

export type BankAccountMatchInput = {
  accounts: readonly MatchableAccount[];
  allowedTypes: readonly AccountType[];
  maskedAccount: string | null;
  institutionCode?: string | null;
  matchText?: string | null;
  defaultAccountId?: string | null;
  allowDefaultBankFallback?: boolean;
};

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

export function normalizeMatchInstitutionCode(code: string | null | undefined): string | null {
  const trimmed = code?.trim().toUpperCase() ?? '';
  return trimmed.length > 0 ? trimmed : null;
}

export function normalizeLastFourDigits(value: string | null | undefined): string | null {
  const digits = value?.replace(/\D/g, '') ?? '';
  return digits.length >= 4 ? digits.slice(-4) : null;
}

function getAccountLastFour(account: MatchableAccount): string | null {
  if (account.lastFourDigits) {
    const digits = account.lastFourDigits.replace(/\D/g, '');
    return digits.length >= 4 ? digits.slice(-4) : null;
  }
  const nameDigits = account.name.replace(/\D/g, '');
  return nameDigits.length >= 4 ? nameDigits.slice(-4) : null;
}

function matchesAccountLastFour(account: MatchableAccount, lastFour: string): boolean {
  if (account.lastFourDigits === lastFour) return true;
  if (!account.lastFourDigits) {
    return account.name.replace(/\D/g, '').endsWith(lastFour);
  }
  return false;
}

function matchesInstitution(account: MatchableAccount, institutionCode: string): boolean {
  return normalizeMatchInstitutionCode(account.institutionCode) === institutionCode;
}

function hasInstitutionConflict(
  account: MatchableAccount,
  institutionCode: string | null,
): boolean {
  if (!institutionCode) return false;
  const accountInst = normalizeMatchInstitutionCode(account.institutionCode);
  return Boolean(accountInst && accountInst !== institutionCode);
}

function hasLastFourConflict(account: MatchableAccount, lastFour: string | null): boolean {
  if (!lastFour) return false;
  const accountLastFour = getAccountLastFour(account);
  return Boolean(accountLastFour && accountLastFour !== lastFour);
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

function findCardProductMatches(
  cards: readonly MatchableAccount[],
  matchText: string | null | undefined,
  productHint: string | null | undefined,
  productHints: readonly string[] | undefined,
): MatchableAccount[] {
  // 1. Check explicit product hint (e.g. from bank email template)
  if (productHint?.trim()) {
    const normalizedHint = productHint.trim().toLowerCase();
    const byHint = cards.filter((card) => card.name.toLowerCase().includes(normalizedHint));
    if (byHint.length > 0) return byHint;
  }

  // 2. Check scored card name tokens against message text
  const text = matchText?.trim();
  if (text) {
    const scored = cards
      .map((card) => ({
        card,
        score: scoreCardNameMatch(card.name, text),
      }))
      .filter((entry) => entry.score > 0);
    if (scored.length > 0) {
      const topScore = Math.max(...scored.map((entry) => entry.score));
      return scored.filter((entry) => entry.score === topScore).map((entry) => entry.card);
    }

    // 3. Check institution-supplied product hints mentioned in text
    if (productHints && productHints.length > 0) {
      const mentionedHints = productHints.filter((hint) => containsTokenPhrase(text, hint));
      if (mentionedHints.length > 0) {
        const byHints = cards.filter((card) =>
          mentionedHints.some((hint) => card.name.toLowerCase().includes(hint)),
        );
        if (byHints.length > 0) return byHints;
      }
    }
  }

  return [];
}

function isCompatibleDefaultAccount(
  candidate: MatchableAccount,
  expectedType: 'bank' | 'credit_card',
  institutionCode: string | null,
  lastFour: string | null,
): boolean {
  if (candidate.isArchived || candidate.type !== expectedType) return false;
  const candidateInst = normalizeMatchInstitutionCode(candidate.institutionCode);
  if (institutionCode && (!candidateInst || institutionCode !== candidateInst)) {
    return false;
  }
  const candidateLastFour = getAccountLastFour(candidate);
  if (lastFour && (!candidateLastFour || lastFour !== candidateLastFour)) {
    return false;
  }
  return true;
}

/**
 * Shared 7-tier credit-card matching strategy used by both SMS and Gmail:
 *  1. Exact institution + last four digits (unique)
 *  2. Exact last four digits with no institution conflict (unique)
 *  3. Institution + exact card product name (unique, no conflicting last four)
 *  4. Exact card product name (unique, no conflicting institution or last four)
 *  5. Institution only (unique compatible card)
 *  6. Compatible default credit card (no conflicting institution or last four)
 *  7. Unresolved
 */
export function matchCreditCardAccount(input: CreditCardMatchInput): AccountMatchResult {
  const activeCards = input.accounts.filter(
    (account) => !account.isArchived && account.type === 'credit_card',
  );
  if (activeCards.length === 0) {
    return { accountId: null, status: 'unresolved', reason: 'no_candidates', usedFallback: false };
  }

  const institutionCode = normalizeMatchInstitutionCode(input.institutionCode);
  const lastFour = normalizeLastFourDigits(input.maskedAccount);
  const scopedCards = institutionCode
    ? activeCards.filter((card) => matchesInstitution(card, institutionCode))
    : activeCards;

  // Priority 1: Exact institution + last four digits
  if (institutionCode && lastFour) {
    const exactMatches = scopedCards.filter((card) => matchesAccountLastFour(card, lastFour));
    if (exactMatches.length === 1) {
      return {
        accountId: exactMatches[0].id,
        status: 'matched',
        reason: 'institution_and_last_four',
        usedFallback: false,
      };
    }
    if (exactMatches.length > 1) {
      const refined = findCardProductMatches(
        exactMatches,
        input.matchText,
        input.productHint,
        input.productHints,
      );
      if (refined.length === 1) {
        return {
          accountId: refined[0].id,
          status: 'matched',
          reason: 'institution_and_last_four',
          usedFallback: false,
        };
      }
      return { accountId: null, status: 'ambiguous', reason: 'ambiguous', usedFallback: false };
    }
  }

  // Priority 2: Exact last four digits with institution conflict checks
  if (lastFour) {
    const allLastFourMatches = activeCards.filter((card) => matchesAccountLastFour(card, lastFour));
    if (allLastFourMatches.length > 0) {
      const nonConflicting = allLastFourMatches.filter(
        (card) => !hasInstitutionConflict(card, institutionCode),
      );
      if (nonConflicting.length === 0) {
        return {
          accountId: null,
          status: 'conflicting',
          reason: 'conflicting_identity',
          usedFallback: false,
        };
      }
      if (nonConflicting.length === 1) {
        // Guard against an explicit product name in the notification contradicting this last-four card.
        const productMatches = findCardProductMatches(
          activeCards,
          input.matchText,
          input.productHint,
          input.productHints,
        );
        if (
          productMatches.length > 0 &&
          !productMatches.some((card) => card.id === nonConflicting[0].id)
        ) {
          return {
            accountId: null,
            status: 'conflicting',
            reason: 'conflicting_identity',
            usedFallback: false,
          };
        }
        return {
          accountId: nonConflicting[0].id,
          status: 'matched',
          reason: 'last_four',
          usedFallback: false,
        };
      }
      return { accountId: null, status: 'ambiguous', reason: 'ambiguous', usedFallback: false };
    }
  }

  // Priority 3: Institution + exact card product name (no conflicting last four)
  if (institutionCode) {
    const productMatches = findCardProductMatches(
      scopedCards,
      input.matchText,
      input.productHint,
      input.productHints,
    );
    if (productMatches.length > 0) {
      const compatible = productMatches.filter((card) => !hasLastFourConflict(card, lastFour));
      if (compatible.length === 0) {
        return {
          accountId: null,
          status: 'conflicting',
          reason: 'conflicting_identity',
          usedFallback: false,
        };
      }
      if (compatible.length === 1) {
        return {
          accountId: compatible[0].id,
          status: 'matched',
          reason: 'institution_and_product_name',
          usedFallback: false,
        };
      }
      return { accountId: null, status: 'ambiguous', reason: 'ambiguous', usedFallback: false };
    }
  }

  // Priority 4: Exact card product name (unique, no conflicting institution or last four)
  const globalProductMatches = findCardProductMatches(
    activeCards,
    input.matchText,
    input.productHint,
    input.productHints,
  );
  if (globalProductMatches.length > 0) {
    const compatible = globalProductMatches.filter(
      (card) =>
        !hasInstitutionConflict(card, institutionCode) && !hasLastFourConflict(card, lastFour),
    );
    if (compatible.length === 0) {
      return {
        accountId: null,
        status: 'conflicting',
        reason: 'conflicting_identity',
        usedFallback: false,
      };
    }
    if (compatible.length === 1) {
      return {
        accountId: compatible[0].id,
        status: 'matched',
        reason: 'product_name',
        usedFallback: false,
      };
    }
    return { accountId: null, status: 'ambiguous', reason: 'ambiguous', usedFallback: false };
  }

  // Explicit last four was present and did not match any card: do not fall back to another card
  // unless default card explicitly matches last four & institution (checked in Priority 6).
  if (!lastFour) {
    // Priority 5: Institution only (only when exactly one compatible card exists)
    if (scopedCards.length === 1) {
      return {
        accountId: scopedCards[0].id,
        status: 'matched',
        reason: 'institution_unique',
        usedFallback: false,
      };
    }
  }

  // Priority 6: Compatible default credit card fallback
  const defaultId = input.defaultCreditCardId?.trim();
  if (defaultId) {
    const defaultCard = activeCards.find((card) => card.id === defaultId);
    if (
      defaultCard &&
      isCompatibleDefaultAccount(defaultCard, 'credit_card', institutionCode, lastFour)
    ) {
      return {
        accountId: defaultCard.id,
        status: 'matched',
        reason: 'default_fallback',
        usedFallback: true,
      };
    }
  }

  // Priority 7: Unresolved
  return {
    accountId: null,
    status: scopedCards.length > 1 ? 'ambiguous' : 'unresolved',
    reason: scopedCards.length > 1 ? 'ambiguous' : 'unresolved',
    usedFallback: false,
  };
}

/**
 * Shared bank/cash account matching strategy used by both SMS and Gmail.
 * Credit cards are strictly excluded from the bank candidate pool.
 */
export function matchBankAccount(input: BankAccountMatchInput): AccountMatchResult {
  const safeAllowedTypes = new Set<AccountType>(
    input.allowedTypes.filter((type) => type !== 'credit_card'),
  );
  const candidates = input.accounts.filter(
    (account) => !account.isArchived && safeAllowedTypes.has(account.type),
  );
  if (candidates.length === 0) {
    return { accountId: null, status: 'unresolved', reason: 'no_candidates', usedFallback: false };
  }

  const institutionCode = normalizeMatchInstitutionCode(input.institutionCode);
  const lastFour = normalizeLastFourDigits(input.maskedAccount);
  const scopedByInstitution = institutionCode
    ? candidates.filter((account) => matchesInstitution(account, institutionCode))
    : candidates;

  // Priority 1: Exact institution + last four digits
  if (institutionCode && lastFour) {
    const exactMatches = scopedByInstitution.filter((account) =>
      matchesAccountLastFour(account, lastFour),
    );
    if (exactMatches.length === 1) {
      return {
        accountId: exactMatches[0].id,
        status: 'matched',
        reason: 'institution_and_last_four',
        usedFallback: false,
      };
    }
    if (exactMatches.length > 1) {
      const refined = refineByAccountName(exactMatches, input.matchText);
      if (refined.length === 1) {
        return {
          accountId: refined[0].id,
          status: 'matched',
          reason: 'context_name',
          usedFallback: false,
        };
      }
      return { accountId: null, status: 'ambiguous', reason: 'ambiguous', usedFallback: false };
    }
  }

  // Priority 2: Exact last four digits with institution conflict checks
  if (lastFour) {
    const lastFourMatches = candidates.filter((account) =>
      matchesAccountLastFour(account, lastFour),
    );
    if (lastFourMatches.length > 0) {
      const nonConflicting = lastFourMatches.filter(
        (account) => !hasInstitutionConflict(account, institutionCode),
      );
      if (nonConflicting.length === 0) {
        return {
          accountId: null,
          status: 'conflicting',
          reason: 'conflicting_identity',
          usedFallback: false,
        };
      }
      if (nonConflicting.length === 1) {
        return {
          accountId: nonConflicting[0].id,
          status: 'matched',
          reason: 'last_four',
          usedFallback: false,
        };
      }
      return { accountId: null, status: 'ambiguous', reason: 'ambiguous', usedFallback: false };
    }
    // Explicit last four disagreed with all accounts of this bank — never guess another account
    if (institutionCode) {
      return {
        accountId: null,
        status: 'conflicting',
        reason: 'conflicting_identity',
        usedFallback: false,
      };
    }
  }

  // Priority 3: Institution only (unique compatible account)
  if (institutionCode && scopedByInstitution.length > 0) {
    if (scopedByInstitution.length === 1) {
      return {
        accountId: scopedByInstitution[0].id,
        status: 'matched',
        reason: 'institution_unique',
        usedFallback: false,
      };
    }
    const refined = refineByAccountName(scopedByInstitution, input.matchText);
    if (refined.length === 1) {
      return {
        accountId: refined[0].id,
        status: 'matched',
        reason: 'context_name',
        usedFallback: false,
      };
    }
  }

  // Priority 4: Context name refinement across allowed types (e.g., named Cash accounts)
  if (input.matchText?.trim()) {
    const compatibleByInstitution = candidates.filter(
      (account) => !hasInstitutionConflict(account, institutionCode),
    );
    const byName = refineByAccountName(compatibleByInstitution, input.matchText);
    if (byName.length === 1 && byName.length < candidates.length) {
      return {
        accountId: byName[0].id,
        status: 'matched',
        reason: 'context_name',
        usedFallback: false,
      };
    }
  }

  // Priority 5: Compatible default bank fallback (never Cash or credit card)
  const allowFallback = input.allowDefaultBankFallback ?? input.allowedTypes.includes('bank');
  const defaultId = input.defaultAccountId?.trim();
  if (allowFallback && defaultId) {
    const defaultAccount = candidates.find((account) => account.id === defaultId);
    if (
      defaultAccount &&
      isCompatibleDefaultAccount(defaultAccount, 'bank', institutionCode, lastFour)
    ) {
      return {
        accountId: defaultAccount.id,
        status: 'matched',
        reason: 'default_fallback',
        usedFallback: true,
      };
    }
  }

  return {
    accountId: null,
    status: scopedByInstitution.length > 1 ? 'ambiguous' : 'unresolved',
    reason: scopedByInstitution.length > 1 ? 'ambiguous' : 'unresolved',
    usedFallback: false,
  };
}

function refineByAccountName(
  candidates: readonly MatchableAccount[],
  matchText: string | null | undefined,
): MatchableAccount[] {
  const text = matchText?.trim();
  if (!text) return [];
  return candidates.filter(
    (account) => account.name.trim().length >= 3 && containsTokenPhrase(text, account.name.trim()),
  );
}
