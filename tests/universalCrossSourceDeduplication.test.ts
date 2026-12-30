import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import type { DbClient } from '../src/core/database/connection/adapter';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import { createAccount, listAccounts } from '../src/core/database/repositories/accounts';
import { listCategories } from '../src/core/database/repositories/categories';
import { clearAllFinanceData } from '../src/core/database/repositories/clearData';
import {
  CROSS_SOURCE_TIME_TOLERANCE_SECONDS,
  extractMaskedLastFour,
  matchCrossSourceRow,
  normalizeInstitutionIdentity,
  normalizeMerchantIdentity,
  parseTimeToSeconds,
  type CrossSourceCandidate,
  type CrossSourceRow,
} from '../src/core/database/repositories/pendingTransactionIdentity';
import {
  setDefaultAccount,
  setDefaultCreditCard,
} from '../src/core/database/repositories/settings';
import {
  approvePendingTransaction,
  autoAddSmsTransaction,
  createPendingTransaction,
  listPendingTransactions,
  rejectPendingTransaction,
  updatePendingTransaction,
} from '../src/core/database/repositories/smsReview';
import {
  createTransaction,
  listTransactions,
} from '../src/core/database/repositories/transactions';
import { skipBankAccountOnboarding } from '../src/features/onboarding/services/bankOnboardingService';
import {
  suggestCreditCardAccountId,
  suggestSmsAccountId,
  type SmsAccount,
} from '../src/features/sms-import/services/smsAccountSuggestion';
import { createBackup, restoreBackup } from '../src/services/backup/backup';
import { matchGmailTransactionAccounts } from '../src/services/gmail/gmailAccountMatcher';
import {
  GMAIL_INSTITUTION_REGISTRY,
  identifyGmailSender,
} from '../src/services/gmail/gmailBankRegistry';
import { parseGmailTransactions } from '../src/services/gmail/gmailTransactionParser';
import { sanitizeMerchantForPersistence } from '../src/shared/utils/merchantSanitization';
import type { Account } from '../src/shared/types/domain';

jest.mock('../src/services/referenceFingerprint', () => ({
  fingerprintReference: async (reference: string) => {
    const normalized = reference.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const fill = (char: string) => char.repeat(64);
    if (normalized === '946431339995') {
      return { referenceHmac: fill('1'), legacyReferenceHash: fill('a') };
    }
    if (normalized === '111122223333') {
      return { referenceHmac: fill('2'), legacyReferenceHash: fill('b') };
    }
    if (normalized === 'AUTH789012') {
      return { referenceHmac: fill('3'), legacyReferenceHash: fill('c') };
    }
    return {
      referenceHmac: normalized
        .slice(0, 1)
        .toLowerCase()
        .repeat(64)
        .replace(/[^a-f0-9]/g, '9'),
      legacyReferenceHash: fill('f'),
    };
  },
}));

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

function makeRow(overrides: Partial<CrossSourceRow> = {}): CrossSourceRow {
  return {
    id: 'row-1',
    local_time: '19:58:00',
    merchant: 'Q598015619@ybl',
    account_id: 'cc-hdfc-0178',
    masked_account: 'XXXX0178',
    institution_code: 'HDFC',
    reference_hmac: null,
    sms_reference_hash: null,
    ...overrides,
  };
}

function makeCandidate(overrides: Partial<CrossSourceCandidate> = {}): CrossSourceCandidate {
  return {
    type: 'expense',
    amountPaise: 5000,
    localDate: '2026-12-26',
    localTime: '19:58:00',
    merchant: 'Q598015619@ybl',
    accountId: 'cc-hdfc-0178',
    maskedAccount: 'XXXX0178',
    institutionCode: 'HDFC',
    referenceHmac: null,
    legacyReferenceHash: null,
    ...overrides,
  };
}

describe('Universal cross-source transaction identity & matching', () => {
  it('normalizes institution codes, last-four digits, merchants, VPAs, and times', () => {
    expect(normalizeInstitutionIdentity('  hdfc  ')).toBe('HDFC');
    expect(normalizeInstitutionIdentity('idfc-first')).toBe('IDFC_FIRST');
    expect(normalizeInstitutionIdentity('   ')).toBeNull();
    expect(normalizeInstitutionIdentity(null)).toBeNull();

    expect(extractMaskedLastFour('XXXX0178')).toBe('0178');
    expect(extractMaskedLastFour('ending with 4321')).toBe('4321');
    expect(extractMaskedLastFour('XX12')).toBeNull();
    expect(extractMaskedLastFour(null)).toBeNull();

    expect(normalizeMerchantIdentity('  Q598015619@YBL. ')).toBe('q598015619@ybl');
    expect(normalizeMerchantIdentity('  9876543210@ybl  ')).toBe('9876543210@ybl');
    expect(normalizeMerchantIdentity('Swiggy Pvt. Ltd.!')).toBe('swiggy pvt ltd');
    expect(normalizeMerchantIdentity('   ')).toBeNull();
    expect(normalizeMerchantIdentity(null)).toBeNull();

    expect(parseTimeToSeconds('00:00')).toBe(0);
    expect(parseTimeToSeconds('19:58')).toBe(19 * 3600 + 58 * 60);
    expect(parseTimeToSeconds('19:58:30')).toBe(19 * 3600 + 58 * 60 + 30);
    expect(parseTimeToSeconds('24:00:00')).toBeNull();
    expect(parseTimeToSeconds('invalid')).toBeNull();
    expect(parseTimeToSeconds(null)).toBeNull();
  });

  it('enforces reference conflicts, institution conflicts, account conflicts, and last-four ambiguity', () => {
    // Conflicting reference HMAC rejects even when all other fields match
    expect(
      matchCrossSourceRow(
        makeRow({ reference_hmac: '1'.repeat(64) }),
        makeCandidate({ referenceHmac: '2'.repeat(64) }),
      ),
    ).toBeNull();

    // Conflicting legacy SHA-256 reference hash rejects
    expect(
      matchCrossSourceRow(
        makeRow({ sms_reference_hash: 'a'.repeat(64) }),
        makeCandidate({ legacyReferenceHash: 'b'.repeat(64) }),
      ),
    ).toBeNull();

    // Conflicting institution rejects
    expect(
      matchCrossSourceRow(
        makeRow({ institution_code: 'HDFC' }),
        makeCandidate({ institutionCode: 'ICICI' }),
      ),
    ).toBeNull();

    // Conflicting account_id rejects
    expect(
      matchCrossSourceRow(makeRow({ account_id: 'acc-1' }), makeCandidate({ accountId: 'acc-2' })),
    ).toBeNull();

    // Conflicting last four digits rejects
    expect(
      matchCrossSourceRow(
        makeRow({ account_id: null, masked_account: 'XXXX0178' }),
        makeCandidate({ accountId: null, maskedAccount: 'XXXX9999' }),
      ),
    ).toBeNull();

    // Same last four + same institution + merchant/time matches as normalized_identity
    expect(
      matchCrossSourceRow(
        makeRow({ account_id: null, masked_account: 'XXXX0178', institution_code: 'HDFC' }),
        makeCandidate({ accountId: null, maskedAccount: 'XXXX0178', institutionCode: 'HDFC' }),
      ),
    ).toBe('normalized_identity');

    // Same last four with BOTH institutions missing requires BOTH merchant AND time within tolerance
    expect(
      matchCrossSourceRow(
        makeRow({ account_id: null, institution_code: null, local_time: null }),
        makeCandidate({ accountId: null, institutionCode: null, localTime: '19:58:00' }),
      ),
    ).toBeNull();
    expect(
      matchCrossSourceRow(
        makeRow({ account_id: null, institution_code: null, merchant: null }),
        makeCandidate({ accountId: null, institutionCode: null, merchant: 'Q598015619@ybl' }),
      ),
    ).toBeNull();
    expect(
      matchCrossSourceRow(
        makeRow({ account_id: null, institution_code: null }),
        makeCandidate({ accountId: null, institutionCode: null }),
      ),
    ).toBe('safe_fallback');

    // Priority 3 safe_fallback: missing accountId/maskedAccount on both sides, all 3 strong signals match
    expect(
      matchCrossSourceRow(
        makeRow({ account_id: null, masked_account: null }),
        makeCandidate({ accountId: null, maskedAccount: null }),
      ),
    ).toBe('safe_fallback');

    // Never merges on amount + date alone (missing merchant and time)
    expect(
      matchCrossSourceRow(
        makeRow({ merchant: null, local_time: null }),
        makeCandidate({ merchant: null, localTime: null }),
      ),
    ).toBeNull();
  });

  it('respects the 120-second time tolerance boundary accurately', () => {
    expect(CROSS_SOURCE_TIME_TOLERANCE_SECONDS).toBe(120);
    // Exactly 120s apart -> match
    expect(
      matchCrossSourceRow(
        makeRow({ local_time: '19:58:00' }),
        makeCandidate({ localTime: '20:00:00' }),
      ),
    ).toBe('normalized_identity');
    // 121s apart -> reject
    expect(
      matchCrossSourceRow(
        makeRow({ local_time: '19:58:00' }),
        makeCandidate({ localTime: '20:00:01' }),
      ),
    ).toBeNull();
    // Conflicting merchant rejects even at identical time
    expect(
      matchCrossSourceRow(makeRow({ merchant: 'Swiggy' }), makeCandidate({ merchant: 'Zomato' })),
    ).toBeNull();
  });
});

describe('UPI VPA sanitization & merchant protections', () => {
  it('preserves valid alphanumeric and digit-leading UPI VPAs while rejecting personal emails, malformed VPAs, sensitive text, and reference IDs', () => {
    expect(sanitizeMerchantForPersistence('Q598015619@ybl', null, { allowVpaMerchant: true })).toBe(
      'Q598015619@ybl',
    );
    expect(sanitizeMerchantForPersistence('9876543210@ybl', null, { allowVpaMerchant: true })).toBe(
      '9876543210@ybl',
    );
    expect(
      sanitizeMerchantForPersistence('user@gmail.com', null, { allowVpaMerchant: true }),
    ).toBeNull();
    expect(
      sanitizeMerchantForPersistence('person@yahoo.com', null, { allowVpaMerchant: true }),
    ).toBeNull();
    expect(
      sanitizeMerchantForPersistence('name@outlook.com', null, { allowVpaMerchant: true }),
    ).toBeNull();
    expect(sanitizeMerchantForPersistence('bad@@ybl', null, { allowVpaMerchant: true })).toBeNull();
    expect(sanitizeMerchantForPersistence('user@', null, { allowVpaMerchant: true })).toBeNull();
    expect(
      sanitizeMerchantForPersistence('Q598015619@ybl', 'Q598015619', { allowVpaMerchant: true }),
    ).toBeNull();
    expect(
      sanitizeMerchantForPersistence('123456789012', null, { allowVpaMerchant: true }),
    ).toBeNull();
    expect(
      sanitizeMerchantForPersistence('Card 0178', null, { allowVpaMerchant: true }),
    ).toBeNull();
  });
});

describe('Default bank and credit card fallback conflict rejection', () => {
  const hdfcBank: SmsAccount = {
    id: 'bank-hdfc',
    name: 'HDFC Bank',
    type: 'bank',
    isArchived: false,
    institutionCode: 'HDFC',
    lastFourDigits: '0662',
  };
  const hdfcBank2: SmsAccount = {
    id: 'bank-hdfc-2',
    name: 'HDFC Salary',
    type: 'bank',
    isArchived: false,
    institutionCode: 'HDFC',
    lastFourDigits: '5555',
  };
  const hdfcCard: SmsAccount = {
    id: 'cc-hdfc-0178',
    name: 'HDFC Pixel Play',
    type: 'credit_card',
    isArchived: false,
    institutionCode: 'HDFC',
    lastFourDigits: '0178',
  };
  const hdfcCard2: SmsAccount = {
    id: 'cc-hdfc-2222',
    name: 'HDFC Millennia',
    type: 'credit_card',
    isArchived: false,
    institutionCode: 'HDFC',
    lastFourDigits: '2222',
  };
  const cashAccount: SmsAccount = {
    id: 'cash-1',
    name: 'Cash',
    type: 'cash',
    isArchived: false,
  };

  it('uses default bank account when no conflict exists and rejects conflicting institution/last-four or Cash', () => {
    const accounts = [hdfcBank, hdfcBank2, hdfcCard, cashAccount];

    // No institution, no last four -> allowed
    expect(
      suggestSmsAccountId(accounts, {
        type: 'expense',
        paymentMethod: 'upi',
        maskedAccount: null,
        institutionCode: null,
        defaultAccountId: hdfcBank.id,
      }),
    ).toBe(hdfcBank.id);

    // Matching institution, no last four, multiple HDFC accounts -> default HDFC allowed
    expect(
      suggestSmsAccountId(accounts, {
        type: 'expense',
        paymentMethod: 'upi',
        maskedAccount: null,
        institutionCode: 'HDFC',
        defaultAccountId: hdfcBank.id,
      }),
    ).toBe(hdfcBank.id);

    // Conflicting institution (AXIS vs default HDFC) -> rejected
    expect(
      suggestSmsAccountId(accounts, {
        type: 'expense',
        paymentMethod: 'upi',
        maskedAccount: null,
        institutionCode: 'AXIS',
        defaultAccountId: hdfcBank.id,
      }),
    ).toBeNull();

    // Conflicting explicit last-four -> rejected
    expect(
      suggestSmsAccountId(accounts, {
        type: 'expense',
        paymentMethod: 'upi',
        maskedAccount: 'XXXX9999',
        institutionCode: 'HDFC',
        defaultAccountId: hdfcBank.id,
      }),
    ).toBeNull();

    // Cash is never selected as bank fallback
    expect(
      suggestSmsAccountId(accounts, {
        type: 'expense',
        paymentMethod: 'upi',
        maskedAccount: null,
        institutionCode: null,
        defaultAccountId: cashAccount.id,
      }),
    ).toBeNull();

    // Credit card is never selected as bank fallback
    expect(
      suggestSmsAccountId(accounts, {
        type: 'expense',
        paymentMethod: 'upi',
        maskedAccount: null,
        institutionCode: null,
        defaultAccountId: hdfcCard.id,
      }),
    ).toBeNull();
  });

  it('uses default credit card when compatible and rejects conflicting issuer/last-four or bank account', () => {
    const accounts = [hdfcBank, hdfcCard, hdfcCard2, cashAccount];

    // No issuer, no last four -> default credit card allowed
    expect(suggestCreditCardAccountId(accounts, null, null, null, hdfcCard.id)).toBe(hdfcCard.id);

    // Matching issuer, no last four, multiple HDFC cards -> default HDFC card allowed
    expect(suggestCreditCardAccountId(accounts, null, 'HDFC', null, hdfcCard.id)).toBe(hdfcCard.id);

    // Conflicting issuer (ICICI vs default HDFC card) -> rejected
    expect(suggestCreditCardAccountId(accounts, null, 'ICICI', null, hdfcCard.id)).toBeNull();

    // Conflicting explicit last-four -> rejected
    expect(suggestCreditCardAccountId(accounts, 'XXXX9999', 'HDFC', null, hdfcCard.id)).toBeNull();

    // Bank account is never selected as credit card fallback
    expect(suggestCreditCardAccountId(accounts, null, null, null, hdfcBank.id)).toBeNull();
  });

  it('enforces identical conflict-rejecting default rules in gmailAccountMatcher', () => {
    const bank = makeAccount({ ...hdfcBank });
    const bank2 = makeAccount({ ...hdfcBank2 });
    const card = makeAccount({ ...hdfcCard });
    const card2 = makeAccount({ ...hdfcCard2 });
    const accounts = [bank, bank2, card, card2];

    const parsedCardNoLastFour = {
      occurrence: 0,
      type: 'expense' as const,
      amountPaise: 5000,
      localDate: '2026-12-26',
      localTime: '19:58:00',
      merchant: 'Q598015619@ybl',
      paymentMethod: 'credit_card' as const,
      referenceId: null,
      maskedAccount: null,
      maskedAccounts: [],
      institutionCode: 'HDFC',
    };

    // Compatible issuer -> default card used
    expect(
      matchGmailTransactionAccounts(accounts, parsedCardNoLastFour, 'HDFC card spend', {
        defaultCreditCardId: card.id,
      }),
    ).toEqual({ accountId: card.id, counterpartyAccountId: null });

    // Conflicting issuer -> null (not HDFC default)
    expect(
      matchGmailTransactionAccounts(
        accounts,
        { ...parsedCardNoLastFour, institutionCode: 'ICICI' },
        'ICICI card spend',
        { defaultCreditCardId: card.id },
      ),
    ).toEqual({ accountId: null, counterpartyAccountId: null });

    // Credit card payment keeps bank on accountId and card on counterpartyAccountId
    expect(
      matchGmailTransactionAccounts(
        accounts,
        {
          ...parsedCardNoLastFour,
          type: 'credit_card_payment',
          paymentMethod: null,
          institutionCode: 'HDFC',
        },
        'Credit card bill payment',
        { defaultAccountId: bank.id, defaultCreditCardId: card.id },
      ),
    ).toEqual({ accountId: bank.id, counterpartyAccountId: card.id });
  });
});

describe('End-to-end HDFC Pixel Play UPI deduplication, VPA survival, and metadata cleanup', () => {
  let db: DbClient;
  let pixelCardId: string;
  let hdfcBankId: string;
  let expenseCategoryId: string;

  beforeEach(async () => {
    db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    await skipBankAccountOnboarding(db);
    const categories = await listCategories(db);
    expenseCategoryId = categories.find((item) => item.kind === 'expense')!.id;
    const bank = await createAccount(db, {
      name: 'HDFC Bank',
      type: 'bank',
      openingBalancePaise: 100_000,
      institutionCode: 'HDFC',
      institutionName: 'HDFC Bank',
      lastFourDigits: '0662',
    });
    const card = await createAccount(db, {
      name: 'HDFC Pixel Play',
      type: 'credit_card',
      openingBalancePaise: 0,
      institutionCode: 'HDFC',
      institutionName: 'HDFC Bank',
      lastFourDigits: '0178',
    });
    hdfcBankId = bank.id;
    pixelCardId = card.id;
    await setDefaultAccount(db, hdfcBankId);
    await setDefaultCreditCard(db, pixelCardId);
  });

  it('Scenario A: SMS arrives first, Email arrives second -> 1 enriched pending entry with SMS + Email sources', async () => {
    const first = await createPendingTransaction(db, {
      id: 'sms-pixel-1',
      source: 'sms',
      fingerprint: 'sms-fp-946431339995',
      type: 'expense',
      amountPaise: 5000,
      localDate: '2026-12-26',
      localTime: '19:58:00',
      merchant: 'Q598015619@ybl',
      paymentMethod: 'credit_card',
      categoryId: null,
      accountId: pixelCardId,
      counterpartyAccountId: null,
      linkedTransactionId: null,
      referenceId: '946431339995',
      maskedAccount: 'XXXX0178',
      institutionCode: 'HDFC',
      confidence: 85,
    });
    expect(first).toEqual({ outcome: 'inserted', id: 'sms-pixel-1' });

    const second = await createPendingTransaction(db, {
      id: 'email-pixel-1',
      source: 'email',
      fingerprint: 'gmail:pixel-1',
      type: 'expense',
      amountPaise: 5000,
      localDate: '2026-12-26',
      localTime: '19:58:00',
      merchant: 'Q598015619@ybl',
      paymentMethod: 'credit_card',
      categoryId: null,
      accountId: pixelCardId,
      counterpartyAccountId: null,
      linkedTransactionId: null,
      referenceId: null,
      maskedAccount: 'XXXX0178',
      institutionCode: 'HDFC',
      confidence: 70,
    });
    expect(second).toEqual({ outcome: 'duplicate', id: 'sms-pixel-1' });

    const pending = await listPendingTransactions(db);
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      id: 'sms-pixel-1',
      source: 'sms',
      sources: ['email', 'sms'],
      merchant: 'Q598015619@ybl',
      accountId: pixelCardId,
      referenceId: 'XXXX9995',
      referenceHmac: '1'.repeat(64),
    });
  });

  it('Scenario B: Email arrives first, SMS arrives second -> 1 enriched entry retaining UPI ref and VPA through edit & approval', async () => {
    const emailRes = await createPendingTransaction(db, {
      id: 'email-pixel-2',
      source: 'email',
      fingerprint: 'gmail:pixel-2',
      type: 'expense',
      amountPaise: 5000,
      localDate: '2026-12-26',
      localTime: '19:58:00',
      merchant: 'Q598015619@ybl',
      paymentMethod: 'credit_card',
      categoryId: null,
      accountId: pixelCardId,
      counterpartyAccountId: null,
      linkedTransactionId: null,
      referenceId: null,
      maskedAccount: 'XXXX0178',
      institutionCode: 'HDFC',
    });
    expect(emailRes).toEqual({ outcome: 'inserted', id: 'email-pixel-2' });

    const smsRes = await createPendingTransaction(db, {
      id: 'sms-pixel-2',
      source: 'sms',
      fingerprint: 'sms-fp-2',
      type: 'expense',
      amountPaise: 5000,
      localDate: '2026-12-26',
      localTime: '19:58:00',
      merchant: 'Q598015619@ybl',
      paymentMethod: 'credit_card',
      categoryId: null,
      accountId: pixelCardId,
      counterpartyAccountId: null,
      linkedTransactionId: null,
      referenceId: '946431339995',
      maskedAccount: 'XXXX0178',
      institutionCode: 'HDFC',
    });
    expect(smsRes).toEqual({ outcome: 'duplicate', id: 'email-pixel-2' });

    // Edit the merged (promoted to 'sms') pending transaction -> VPA must survive!
    await updatePendingTransaction(db, 'email-pixel-2', {
      type: 'expense',
      amountPaise: 5000,
      localDate: '2026-12-26',
      localTime: '19:58:00',
      merchant: 'Q598015619@ybl',
      paymentMethod: 'credit_card',
      categoryId: null,
      accountId: pixelCardId,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    });

    const [edited] = await listPendingTransactions(db);
    expect(edited.merchant).toBe('Q598015619@ybl');
    expect(edited.sources).toEqual(['email', 'sms']);
    expect(edited.referenceHmac).toBe('1'.repeat(64));

    // Approve -> VPA survives into transactions and pending_tx_sources:* is cleaned up
    const outcome = await approvePendingTransaction(db, 'email-pixel-2', {
      type: 'expense',
      amountPaise: 5000,
      localDate: '2026-12-26',
      localTime: '19:58:00',
      merchant: 'Q598015619@ybl',
      paymentMethod: 'credit_card',
      categoryId: expenseCategoryId,
      accountId: pixelCardId,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    });
    expect(outcome).toBe('approved');

    const ledger = await listTransactions(db);
    expect(ledger).toHaveLength(1);
    expect(ledger[0].merchant).toBe('Q598015619@ybl');
    expect(ledger[0].accountId).toBe(pixelCardId);

    const remainingMeta = await db.get<{ value: string }>(
      'SELECT value FROM app_settings WHERE key = ?',
      ['pending_tx_sources:email-pixel-2'],
    );
    expect(remainingMeta).toBeUndefined();

    // Late-arriving email with no accountId must match the approved ledger row via LEFT JOIN accounts
    const lateEmail = await createPendingTransaction(db, {
      id: 'email-pixel-late',
      source: 'email',
      fingerprint: 'gmail:pixel-late',
      type: 'expense',
      amountPaise: 5000,
      localDate: '2026-12-26',
      localTime: '19:58:00',
      merchant: 'Q598015619@ybl',
      paymentMethod: 'credit_card',
      categoryId: null,
      accountId: null,
      counterpartyAccountId: null,
      linkedTransactionId: null,
      referenceId: null,
      maskedAccount: 'XXXX0178',
      institutionCode: 'HDFC',
    });
    expect(lateEmail.outcome).toBe('duplicate');
    expect(await listPendingTransactions(db)).toHaveLength(0);
  });

  it('autoAddSmsTransaction deduplicates against matching pending email using maskedAccount + institutionCode', async () => {
    await createPendingTransaction(db, {
      id: 'email-for-autoadd',
      source: 'email',
      fingerprint: 'gmail:autoadd-1',
      type: 'expense',
      amountPaise: 5000,
      localDate: '2026-12-26',
      localTime: '19:58:00',
      merchant: 'Q598015619@ybl',
      paymentMethod: 'credit_card',
      categoryId: null,
      accountId: null,
      counterpartyAccountId: null,
      linkedTransactionId: null,
      referenceId: null,
      maskedAccount: 'XXXX0178',
      institutionCode: 'HDFC',
    });

    const added = await autoAddSmsTransaction(
      db,
      'sms-autoadd-fp',
      {
        type: 'expense',
        amountPaise: 5000,
        localDate: '2026-12-26',
        localTime: '19:58:00',
        merchant: 'Q598015619@ybl',
        paymentMethod: 'credit_card',
        categoryId: null,
        accountId: null,
        counterpartyAccountId: null,
        linkedTransactionId: null,
      },
      '946431339995',
      { maskedAccount: 'XXXX0178', institutionCode: 'HDFC' },
    );
    expect(added).toBeNull();
    expect(await listTransactions(db)).toHaveLength(0);

    const [enriched] = await listPendingTransactions(db);
    expect(enriched.id).toBe('email-for-autoadd');
    expect(enriched.sources).toEqual(['email', 'sms']);
    expect(enriched.referenceHmac).toBe('1'.repeat(64));
  });

  it('clears pending_tx_sources:* during clearAllFinanceData and reconciles orphans during backup restore', async () => {
    await createPendingTransaction(db, {
      id: 'pending-to-keep',
      source: 'sms',
      fingerprint: 'sms-keep-fp',
      type: 'expense',
      amountPaise: 1000,
      localDate: '2026-12-26',
      localTime: '10:00:00',
      merchant: 'Q598015619@ybl',
      paymentMethod: 'credit_card',
      categoryId: null,
      accountId: pixelCardId,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    });
    await db.run(
      `INSERT INTO app_settings (key, value) VALUES ('pending_tx_sources:orphan-id', 'email,sms')`,
    );

    const backup = await createBackup(db);
    // Reject retains pending_tx_sources:* linked to the dismissed tombstone for cross-source deduplication
    await rejectPendingTransaction(db, 'pending-to-keep');
    expect(
      await db.get<{ value: string }>('SELECT value FROM app_settings WHERE key = ?', [
        'pending_tx_sources:pending-to-keep',
      ]),
    ).toEqual({ value: 'sms' });

    // Restore into a fresh DB -> orphan key pruned, valid VPA preserved
    const dest = await createSqlJsClient();
    await migrate(dest);
    await seedIfEmpty(dest);
    await restoreBackup(dest, backup, { mode: 'replace', confirmed: true });

    const orphan = await dest.get('SELECT value FROM app_settings WHERE key = ?', [
      'pending_tx_sources:orphan-id',
    ]);
    expect(orphan).toBeUndefined();

    // clearAllFinanceData wipes all pending_tx_sources:* keys
    await dest.run(
      `INSERT INTO app_settings (key, value) VALUES ('pending_tx_sources:stale-1', 'sms')`,
    );
    await clearAllFinanceData(dest);
    const remaining = await dest.all<{ key: string }>(
      `SELECT key FROM app_settings WHERE key LIKE 'pending_tx_sources:%'`,
    );
    expect(remaining).toEqual([]);
  });

  it('parses HDFC Pixel Play email alerts with VPA and registers all institution codes without duplicates', () => {
    const emailBody =
      'Thank you for using your HDFC Bank Pixel Play Credit Card ending 0178. We noticed a transaction of Rs. 50.00 at Q598015619@ybl on 26-12-2026 at 19:58.';
    const parsed = parseGmailTransactions(emailBody, Date.parse('2026-12-26T14:28:00Z'), 'HDFC');
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({
      type: 'expense',
      amountPaise: 5000,
      localDate: '2026-12-26',
      localTime: '19:58:00',
      merchant: 'Q598015619@ybl',
      paymentMethod: 'credit_card',
      maskedAccount: 'XXXX0178',
      institutionCode: 'HDFC',
    });

    // Ensure registry has unique institution codes
    const codes = GMAIL_INSTITUTION_REGISTRY.map((entry) => entry.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(identifyGmailSender('alerts@hdfcbank.net')?.institutionCode).toBe('HDFC');
    expect(identifyGmailSender('alerts@hdfcbank.net')?.isVerifiedDomain).toBe(true);
    // Newly added unverified domains are flagged verified: false
    expect(identifyGmailSender('alerts@bandhanbank.com')?.institutionCode).toBe('BANDHAN');
    expect(identifyGmailSender('alerts@bandhanbank.com')?.isVerifiedDomain).toBe(false);
    expect(identifyGmailSender('alerts@paytmbank.com')?.institutionCode).toBe('PAYTM_PB');
    expect(identifyGmailSender('alerts@citibank.co.in')?.institutionCode).toBe('CITI');
  });

  it('preserves UPI VPA in createTransaction + backup/restore round-trip', async () => {
    const accounts = await listAccounts(db);
    expect(accounts.some((a) => a.id === hdfcBankId)).toBe(true);
    await createTransaction(db, {
      type: 'expense',
      amountPaise: 7500,
      categoryId: expenseCategoryId,
      accountId: pixelCardId,
      counterpartyAccountId: null,
      paymentMethod: 'credit_card',
      localDate: '2026-12-26',
      localTime: '20:05:00',
      note: null,
      merchant: '9876543210@ybl',
      loanId: null,
      linkedTransactionId: null,
    });
    const backup = await createBackup(db);
    const dest = await createSqlJsClient();
    await migrate(dest);
    await seedIfEmpty(dest);
    await restoreBackup(dest, backup, { mode: 'replace', confirmed: true });
    const restored = await listTransactions(dest);
    expect(restored.some((tx) => tx.merchant === '9876543210@ybl')).toBe(true);
  });
});
