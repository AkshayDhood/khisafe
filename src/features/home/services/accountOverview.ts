import type { Account, LedgerTransaction } from '../../../shared/types/domain';

export type HomeAccountItem = {
  account: Account;
  balance: number;
};

export type HomeCreditCardItem = {
  account: Account;
  outstandingDue: number;
};

export function groupActiveAccountsForHome(
  accountBalances: readonly { account: Account; balance: number }[],
): {
  cashAccounts: HomeAccountItem[];
  bankAccounts: HomeAccountItem[];
  creditCardAccounts: HomeCreditCardItem[];
} {
  const cashAccounts: HomeAccountItem[] = [];
  const bankAccounts: HomeAccountItem[] = [];
  const creditCardAccounts: HomeCreditCardItem[] = [];

  for (const item of accountBalances) {
    if (item.account.isArchived) continue;
    if (item.account.type === 'credit_card') {
      creditCardAccounts.push({
        account: item.account,
        outstandingDue: Math.max(0, item.balance),
      });
    } else if (item.account.type === 'cash') {
      cashAccounts.push({
        account: item.account,
        balance: item.balance,
      });
    } else {
      bankAccounts.push({
        account: item.account,
        balance: item.balance,
      });
    }
  }

  return { cashAccounts, bankAccounts, creditCardAccounts };
}

export function formatAccountSubtitle(account: Account): string {
  const parts: string[] = [];
  if (account.institutionName && account.institutionName !== account.name) {
    parts.push(account.institutionName);
  }
  if (account.lastFourDigits) {
    parts.push(`•••• ${account.lastFourDigits}`);
  }
  if (parts.length > 0) {
    return parts.join(' · ');
  }
  switch (account.type) {
    case 'cash':
      return 'Cash';
    case 'credit_card':
      return 'Credit card';
    case 'bank':
    default:
      return 'Bank';
  }
}

export function formatAccountTransactionDirection(
  tx: LedgerTransaction,
  selectedAccountId: string,
  accountMap: ReadonlyMap<string, Account>,
): { label: string | null; signOverride?: '+' | '-' } {
  if (tx.type === 'transfer') {
    if (tx.accountId === selectedAccountId && tx.counterpartyAccountId === selectedAccountId) {
      return { label: 'Historical internal transfer', signOverride: undefined };
    }
    if (tx.accountId === selectedAccountId) {
      const dest = tx.counterpartyAccountId
        ? accountMap.get(tx.counterpartyAccountId)?.name
        : undefined;
      return {
        label: dest ? `Transfer out to ${dest}` : 'Transfer out',
        signOverride: '-',
      };
    }
    if (tx.counterpartyAccountId === selectedAccountId) {
      const src = tx.accountId ? accountMap.get(tx.accountId)?.name : undefined;
      return {
        label: src ? `Transfer in from ${src}` : 'Transfer in',
        signOverride: '+',
      };
    }
  }
  if (tx.type === 'credit_card_payment') {
    if (tx.accountId === selectedAccountId && tx.counterpartyAccountId === selectedAccountId) {
      return { label: 'Historical card payment', signOverride: undefined };
    }
    if (tx.accountId === selectedAccountId) {
      const card = tx.counterpartyAccountId
        ? accountMap.get(tx.counterpartyAccountId)?.name
        : undefined;
      return {
        label: card ? `Card payment to ${card}` : 'Card payment',
        signOverride: '-',
      };
    }
    if (tx.counterpartyAccountId === selectedAccountId) {
      const payer = tx.accountId ? accountMap.get(tx.accountId)?.name : undefined;
      return {
        label: payer ? `Card payment from ${payer}` : 'Card payment received',
        signOverride: '+',
      };
    }
  }
  return { label: null };
}
