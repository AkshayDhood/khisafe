import { describe, expect, it } from '@jest/globals';
import { matchGmailTransactionAccounts } from '../src/services/gmail/gmailAccountMatcher';
import type { ParsedGmailTransaction } from '../src/services/gmail/gmailTransactionParser';
import type { Account } from '../src/shared/types/domain';

function makeAccount(overrides: Partial<Account> & Pick<Account, 'id' | 'name' | 'type'>): Account {
  return {
    openingBalancePaise: 0,
    creditLimitPaise: null,
    isArchived: false,
    institutionCode: null,
    institutionName: null,
    lastFourDigits: null,
    billingCycleClosingDay: null,
    paymentDueDay: null,
    advanceReminderEnabled: false,
    reminderDaysBefore: 3,
    dueDateReminderEnabled: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeParsed(overrides: Partial<ParsedGmailTransaction> = {}): ParsedGmailTransaction {
  return {
    type: 'expense',
    amountPaise: 100_000,
    localDate: '2026-12-01',
    localTime: '12:00:00',
    merchant: 'Test Store',
    paymentMethod: 'upi',
    maskedAccount: null,
    maskedAccounts: [],
    institutionCode: null,
    referenceId: null,
    occurrence: 0,
    ...overrides,
  };
}

describe('Gmail account matching (gmailAccountMatcher)', () => {
  const hdfcBank = makeAccount({
    id: 'bank-hdfc-0662',
    name: 'HDFC Bank',
    type: 'bank',
    institutionCode: 'HDFC',
    lastFourDigits: '0662',
  });
  const iciciBank = makeAccount({
    id: 'bank-icici-1111',
    name: 'ICICI Bank',
    type: 'bank',
    institutionCode: 'ICICI',
    lastFourDigits: '1111',
  });
  const hdfcPixel = makeAccount({
    id: 'cc-hdfc-pixel-0178',
    name: 'HDFC Pixel Play',
    type: 'credit_card',
    institutionCode: 'HDFC',
    lastFourDigits: '0178',
  });
  const hdfcMillennia = makeAccount({
    id: 'cc-hdfc-millennia-2222',
    name: 'HDFC Millennia',
    type: 'credit_card',
    institutionCode: 'HDFC',
    lastFourDigits: '2222',
  });
  const iciciCoral = makeAccount({
    id: 'cc-icici-coral-4000',
    name: 'ICICI Coral',
    type: 'credit_card',
    institutionCode: 'ICICI',
    lastFourDigits: '4000',
  });
  const cashAccount = makeAccount({
    id: 'cash-main',
    name: 'Cash',
    type: 'cash',
  });
  const archivedHdfc = makeAccount({
    id: 'bank-hdfc-old',
    name: 'HDFC Old',
    type: 'bank',
    institutionCode: 'HDFC',
    lastFourDigits: '0662',
    isArchived: true,
  });

  const allAccounts = [
    hdfcBank,
    iciciBank,
    hdfcPixel,
    hdfcMillennia,
    iciciCoral,
    cashAccount,
    archivedHdfc,
  ];

  it('matches exact institution + last-four digits within allowed account type', () => {
    const result = matchGmailTransactionAccounts(
      allAccounts,
      makeParsed({
        type: 'expense',
        paymentMethod: 'upi',
        institutionCode: 'HDFC',
        maskedAccount: 'XXXX0662',
        maskedAccounts: [{ kind: 'bank', lastFour: '0662' }],
      }),
      'UPI debit from HDFC Bank account XX0662',
    );
    expect(result).toEqual({ accountId: 'bank-hdfc-0662', counterpartyAccountId: null });
  });

  it('never assigns credit card transactions to bank accounts or vice versa', () => {
    const cardTx = matchGmailTransactionAccounts(
      [hdfcBank, iciciBank],
      makeParsed({
        type: 'expense',
        paymentMethod: 'credit_card',
        institutionCode: 'HDFC',
        maskedAccount: 'XXXX0662',
        maskedAccounts: [{ kind: 'card', lastFour: '0662' }],
      }),
      'HDFC Bank Credit Card 0662',
    );
    expect(cardTx.accountId).toBeNull();

    const bankTx = matchGmailTransactionAccounts(
      [hdfcPixel, iciciCoral],
      makeParsed({
        type: 'expense',
        paymentMethod: 'upi',
        institutionCode: 'HDFC',
        maskedAccount: 'XXXX0178',
        maskedAccounts: [{ kind: 'bank', lastFour: '0178' }],
      }),
      'UPI debit from HDFC account 0178',
    );
    expect(bankTx.accountId).toBeNull();
  });

  it('ignores archived accounts even when institution and last-four match', () => {
    const result = matchGmailTransactionAccounts(
      [archivedHdfc],
      makeParsed({
        type: 'expense',
        paymentMethod: 'upi',
        institutionCode: 'HDFC',
        maskedAccount: 'XXXX0662',
        maskedAccounts: [{ kind: 'bank', lastFour: '0662' }],
      }),
      'HDFC debit XX0662',
    );
    expect(result.accountId).toBeNull();
  });

  it('does not fall back to another account of the same bank when explicit last-four disagrees', () => {
    const result = matchGmailTransactionAccounts(
      allAccounts,
      makeParsed({
        type: 'expense',
        paymentMethod: 'upi',
        institutionCode: 'HDFC',
        maskedAccount: 'XXXX9999',
        maskedAccounts: [{ kind: 'bank', lastFour: '9999' }],
      }),
      'HDFC debit XX9999',
    );
    expect(result.accountId).toBeNull();
  });

  it('matches credit card by product hint when last-four is absent', () => {
    const pixelMatch = matchGmailTransactionAccounts(
      allAccounts,
      makeParsed({
        type: 'expense',
        paymentMethod: 'credit_card',
        institutionCode: 'HDFC',
        cardProductHint: 'pixel play',
      }),
      'Transaction on your HDFC Bank Pixel Play Credit Card',
    );
    expect(pixelMatch.accountId).toBe('cc-hdfc-pixel-0178');

    const coralMatch = matchGmailTransactionAccounts(
      allAccounts,
      makeParsed({
        type: 'expense',
        paymentMethod: 'credit_card',
        institutionCode: 'ICICI',
      }),
      'Alert: ICICI Bank Coral Credit Card spent Rs 500',
    );
    expect(coralMatch.accountId).toBe('cc-icici-coral-4000');
  });

  it('returns null when multiple credit cards match institution with no distinguishing hint', () => {
    const result = matchGmailTransactionAccounts(
      [hdfcPixel, hdfcMillennia],
      makeParsed({
        type: 'expense',
        paymentMethod: 'credit_card',
        institutionCode: 'HDFC',
      }),
      'Alert: HDFC Bank Credit Card spent Rs 500',
    );
    expect(result.accountId).toBeNull();
  });

  it('matches both bank accounts on a transfer', () => {
    const result = matchGmailTransactionAccounts(
      allAccounts,
      makeParsed({
        type: 'transfer',
        paymentMethod: 'bank_transfer',
        institutionCode: 'HDFC',
        maskedAccounts: [
          { kind: 'bank', lastFour: '0662' },
          { kind: 'bank', lastFour: '1111' },
        ],
      }),
      'NEFT transfer from XX0662 to XX1111',
    );
    expect(result).toEqual({
      accountId: 'bank-hdfc-0662',
      counterpartyAccountId: 'bank-icici-1111',
    });
  });

  it('matches bank source and credit card counterparty on credit_card_payment', () => {
    const result = matchGmailTransactionAccounts(
      allAccounts,
      makeParsed({
        type: 'credit_card_payment',
        paymentMethod: 'bank_transfer',
        institutionCode: 'ICICI',
        maskedAccounts: [
          { kind: 'bank', lastFour: '0662' },
          { kind: 'card', lastFour: '4000' },
        ],
      }),
      'Payment received on ICICI Bank Coral Credit Card 4000 from XX0662',
    );
    expect(result).toEqual({
      accountId: 'bank-hdfc-0662',
      counterpartyAccountId: 'cc-icici-coral-4000',
    });
  });

  it('matches cash account by explicit name when multiple cash accounts exist', () => {
    const mainWallet = makeAccount({
      id: 'cash-main-wallet',
      name: 'Main Wallet',
      type: 'cash',
    });
    const pettyCash = makeAccount({
      id: 'cash-petty',
      name: 'Petty Cash',
      type: 'cash',
    });
    const result = matchGmailTransactionAccounts(
      [mainWallet, pettyCash],
      makeParsed({
        type: 'expense',
        paymentMethod: 'cash',
      }),
      'Paid via Petty Cash at grocery store',
    );
    expect(result.accountId).toBe('cash-petty');

    // Single cash account without institution or lastFour stays unresolved
    const singleResult = matchGmailTransactionAccounts(
      allAccounts,
      makeParsed({
        type: 'expense',
        paymentMethod: 'cash',
      }),
      'Paid via Cash at grocery store',
    );
    expect(singleResult.accountId).toBeNull();
  });

  it('uses explicit card reference when paymentMethod is missing and not debit_card', () => {
    const result = matchGmailTransactionAccounts(
      allAccounts,
      makeParsed({
        type: 'expense',
        paymentMethod: null,
        institutionCode: 'HDFC',
        maskedAccounts: [{ kind: 'card', lastFour: '0178' }],
      }),
      'Card transaction ending 0178',
    );
    expect(result.accountId).toBe('cc-hdfc-pixel-0178');
  });

  it('does not match a different account ending even for the same HDFC institution', () => {
    const otherHdfc = makeAccount({
      id: 'bank-hdfc-9876',
      name: 'HDFC Secondary',
      type: 'bank',
      institutionCode: 'HDFC',
      lastFourDigits: '9876',
    });
    const result = matchGmailTransactionAccounts(
      [otherHdfc],
      makeParsed({
        type: 'expense',
        paymentMethod: 'upi',
        institutionCode: 'HDFC',
        maskedAccount: 'XXXX0662',
        maskedAccounts: [{ kind: 'bank', lastFour: '0662' }],
      }),
      'Rs.4500.00 is debited from your account ending 0662 towards VPA *******hood@ybl (AKSHAY BABURAO DHOOD) on 31-12-26.',
    );
    expect(result).toEqual({ accountId: null, counterpartyAccountId: null });
  });
});
