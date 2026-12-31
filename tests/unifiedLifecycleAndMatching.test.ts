import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { DbClient } from '../src/core/database/connection/adapter';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import { createAccount } from '../src/core/database/repositories/accounts';
import { listCategories } from '../src/core/database/repositories/categories';
import {
  approvePendingTransaction,
  autoAddSmsTransaction,
  createPendingTransaction,
  listPendingTransactions,
  rejectPendingTransaction,
} from '../src/core/database/repositories/smsReview';
import { listTransactions } from '../src/core/database/repositories/transactions';
import { createBackup, restoreBackup } from '../src/services/backup/backup';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import {
  suggestCreditCardAccountId,
  suggestSmsAccountId,
} from '../src/features/sms-import/services/smsAccountSuggestion';
import { matchGmailTransactionAccounts } from '../src/services/gmail/gmailAccountMatcher';
import { parseGmailTransactions } from '../src/services/gmail/gmailTransactionParser';
import { matchCreditCardAccount, matchBankAccount } from '../src/shared/utils/accountMatcher';
import type { Account } from '../src/shared/types/domain';

jest.mock('../src/services/referenceFingerprint', () => ({
  fingerprintReference: async (reference: string) => {
    const normalized = reference
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');
    const pad = (prefix: string) =>
      `${prefix}${Array.from(normalized)
        .map((ch) => ch.charCodeAt(0).toString(16).padStart(2, '0'))
        .join('')}`
        .padEnd(64, '0')
        .slice(0, 64);
    return {
      referenceHmac: pad('a1'),
      legacyReferenceHash: pad('b2'),
    };
  },
}));

describe('Phase 1A: Pending transaction lifecycle & dismissed tombstone deduplication', () => {
  let db: DbClient;
  let hdfcBankId: string;
  let hdfcPixelCardId: string;
  let foodCategoryId: string;

  beforeEach(async () => {
    db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    const bank = await createAccount(db, {
      name: 'HDFC Savings',
      type: 'bank',
      openingBalancePaise: 500000,
      institutionCode: 'HDFC',
      institutionName: 'HDFC Bank',
      lastFourDigits: '0662',
    });
    const card = await createAccount(db, {
      name: 'HDFC Pixel Play',
      type: 'credit_card',
      openingBalancePaise: 0,
      creditLimitPaise: 10000000,
      institutionCode: 'HDFC',
      institutionName: 'HDFC Bank',
      lastFourDigits: '0178',
    });
    hdfcBankId = bank.id;
    hdfcPixelCardId = card.id;
    const categories = await listCategories(db, 'expense');
    foodCategoryId = categories[0]!.id;
  });

  it('rejected SMS tombstone suppresses subsequent matching Gmail (with reference)', async () => {
    await createPendingTransaction(db, {
      id: 'sms-reject-1',
      source: 'sms',
      fingerprint: 'sms-reject-fp-1',
      referenceId: '601234567890',
      maskedAccount: 'XXXX0178',
      institutionCode: 'HDFC',
      type: 'expense',
      amountPaise: 45000,
      localDate: '2026-12-20',
      localTime: '14:22:10',
      merchant: 'shop123@ybl',
      paymentMethod: 'credit_card',
      categoryId: foodCategoryId,
      accountId: hdfcPixelCardId,
      counterpartyAccountId: null,
      linkedTransactionId: null,
      confidence: 85,
    });

    await rejectPendingTransaction(db, 'sms-reject-1');
    expect(await listPendingTransactions(db)).toHaveLength(0);

    // Same transaction arrives from Gmail with different fingerprint but same reference
    const emailResult = await createPendingTransaction(db, {
      id: 'gmail-after-reject-1',
      source: 'email',
      fingerprint: 'gmail:11111111111111111111111111111111',
      referenceId: '601234567890',
      maskedAccount: 'XXXX0178',
      institutionCode: 'HDFC',
      type: 'expense',
      amountPaise: 45000,
      localDate: '2026-12-20',
      localTime: '14:22:15',
      merchant: 'shop123@ybl',
      paymentMethod: 'credit_card',
      categoryId: foodCategoryId,
      accountId: hdfcPixelCardId,
      counterpartyAccountId: null,
      linkedTransactionId: null,
      confidence: 0,
    });

    expect(emailResult.outcome).toBe('duplicate');
    expect(await listPendingTransactions(db)).toHaveLength(0);
    // Repeated delivery remains suppressed
    const repeatResult = await createPendingTransaction(db, {
      id: 'gmail-after-reject-2',
      source: 'email',
      fingerprint: 'gmail:22222222222222222222222222222222',
      referenceId: '601234567890',
      maskedAccount: 'XXXX0178',
      institutionCode: 'HDFC',
      type: 'expense',
      amountPaise: 45000,
      localDate: '2026-12-20',
      localTime: '14:22:15',
      merchant: 'shop123@ybl',
      paymentMethod: 'credit_card',
      categoryId: foodCategoryId,
      accountId: hdfcPixelCardId,
      counterpartyAccountId: null,
      linkedTransactionId: null,
      confidence: 0,
    });
    expect(repeatResult.outcome).toBe('duplicate');
    expect(await listPendingTransactions(db)).toHaveLength(0);

    // Tombstone remains dismissed and preserves identity
    const tombstone = await db.get<{
      status: string;
      reference_hmac: string | null;
      dedupe_key: string | null;
    }>('SELECT status, reference_hmac, dedupe_key FROM pending_transactions WHERE id = ?', [
      'sms-reject-1',
    ]);
    expect(tombstone?.status).toBe('dismissed');
    expect(tombstone?.reference_hmac).toBeTruthy();
    expect(tombstone?.dedupe_key).toMatch(/^ref:/);
  });

  it('rejected Gmail tombstone suppresses subsequent matching SMS (cross-source without reference)', async () => {
    await createPendingTransaction(db, {
      id: 'gmail-reject-no-ref',
      source: 'email',
      fingerprint: 'gmail:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      referenceId: null,
      maskedAccount: 'XXXX0662',
      institutionCode: 'HDFC',
      type: 'expense',
      amountPaise: 25000,
      localDate: '2026-12-21',
      localTime: '10:00:00',
      merchant: 'SWIGGY',
      paymentMethod: 'upi',
      categoryId: foodCategoryId,
      accountId: hdfcBankId,
      counterpartyAccountId: null,
      linkedTransactionId: null,
      confidence: 0,
    });
    await rejectPendingTransaction(db, 'gmail-reject-no-ref');

    const smsResult = await createPendingTransaction(db, {
      id: 'sms-after-gmail-reject',
      source: 'sms',
      fingerprint: 'sms-after-gmail-reject-fp',
      referenceId: null,
      maskedAccount: 'XXXX0662',
      institutionCode: 'HDFC',
      type: 'expense',
      amountPaise: 25000,
      localDate: '2026-12-21',
      localTime: '10:00:45',
      merchant: 'SWIGGY BANGALORE',
      paymentMethod: 'upi',
      categoryId: foodCategoryId,
      accountId: hdfcBankId,
      counterpartyAccountId: null,
      linkedTransactionId: null,
      confidence: 85,
    });

    expect(smsResult.outcome).toBe('duplicate');
    expect(await listPendingTransactions(db)).toHaveLength(0);

    // Auto-add SMS also respects dismissed tombstone
    const autoAdded = await autoAddSmsTransaction(
      db,
      'sms-auto-after-reject-fp',
      {
        type: 'expense',
        amountPaise: 25000,
        localDate: '2026-12-21',
        localTime: '10:00:45',
        merchant: 'SWIGGY BANGALORE',
        paymentMethod: 'upi',
        categoryId: foodCategoryId,
        accountId: hdfcBankId,
        counterpartyAccountId: null,
        linkedTransactionId: null,
      },
      null,
      { maskedAccount: 'XXXX0662', institutionCode: 'HDFC' },
    );
    expect(autoAdded).toBeNull();
    expect(await listTransactions(db)).toHaveLength(0);
  });

  it('approved SMS suppresses subsequent Gmail and approved Gmail suppresses subsequent SMS', async () => {
    await createPendingTransaction(db, {
      id: 'sms-approve-1',
      source: 'sms',
      fingerprint: 'sms-approve-fp-1',
      referenceId: '777788889999',
      maskedAccount: 'XXXX0662',
      institutionCode: 'HDFC',
      type: 'expense',
      amountPaise: 12000,
      localDate: '2026-12-22',
      localTime: '12:00:00',
      merchant: 'CAFE@ybl',
      paymentMethod: 'upi',
      categoryId: foodCategoryId,
      accountId: hdfcBankId,
      counterpartyAccountId: null,
      linkedTransactionId: null,
      confidence: 85,
    });

    const approveOutcome = await approvePendingTransaction(db, 'sms-approve-1', {
      type: 'expense',
      amountPaise: 12000,
      localDate: '2026-12-22',
      localTime: '12:00:00',
      merchant: 'CAFE@ybl',
      paymentMethod: 'upi',
      categoryId: foodCategoryId,
      accountId: hdfcBankId,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    });
    expect(approveOutcome).toBe('approved');
    expect(await listPendingTransactions(db)).toHaveLength(0);
    const txs = await listTransactions(db);
    expect(txs).toHaveLength(1);
    expect(txs[0]?.merchant).toBe('CAFE@ybl');

    const gmailAfterApprove = await createPendingTransaction(db, {
      id: 'gmail-after-approve-1',
      source: 'email',
      fingerprint: 'gmail:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      referenceId: '777788889999',
      maskedAccount: 'XXXX0662',
      institutionCode: 'HDFC',
      type: 'expense',
      amountPaise: 12000,
      localDate: '2026-12-22',
      localTime: '12:00:20',
      merchant: 'CAFE@ybl',
      paymentMethod: 'upi',
      categoryId: foodCategoryId,
      accountId: hdfcBankId,
      counterpartyAccountId: null,
      linkedTransactionId: null,
      confidence: 0,
    });
    expect(gmailAfterApprove.outcome).toBe('duplicate');
    expect(await listPendingTransactions(db)).toHaveLength(0);
  });

  it('simultaneous SMS and Gmail inserts create only one logical pending transaction', async () => {
    const [smsRes, gmailRes] = await Promise.all([
      createPendingTransaction(db, {
        id: 'race-sms-1',
        source: 'sms',
        fingerprint: 'sms-race-fp-1',
        referenceId: '999988887777',
        maskedAccount: 'XXXX0178',
        institutionCode: 'HDFC',
        type: 'expense',
        amountPaise: 50000,
        localDate: '2026-12-23',
        localTime: '09:30:00',
        merchant: 'merchant@okaxis',
        paymentMethod: 'credit_card',
        categoryId: foodCategoryId,
        accountId: hdfcPixelCardId,
        counterpartyAccountId: null,
        linkedTransactionId: null,
        confidence: 85,
      }),
      createPendingTransaction(db, {
        id: 'race-gmail-1',
        source: 'email',
        fingerprint: 'gmail:cccccccccccccccccccccccccccccccc',
        referenceId: '999988887777',
        maskedAccount: 'XXXX0178',
        institutionCode: 'HDFC',
        type: 'expense',
        amountPaise: 50000,
        localDate: '2026-12-23',
        localTime: '09:30:10',
        merchant: 'merchant@okaxis',
        paymentMethod: 'credit_card',
        categoryId: foodCategoryId,
        accountId: hdfcPixelCardId,
        counterpartyAccountId: null,
        linkedTransactionId: null,
        confidence: 0,
      }),
    ]);

    const outcomes = [smsRes.outcome, gmailRes.outcome].sort();
    expect(outcomes).toEqual(['duplicate', 'inserted']);
    const pending = await listPendingTransactions(db);
    expect(pending).toHaveLength(1);
    expect(pending[0]?.sources).toEqual(['email', 'sms']);
  });
});

describe('Phase 1B: Gmail HDFC UPI template VPA preservation', () => {
  it('preserves valid VPA beneficiary name and rejects personal email addresses', () => {
    const emailText =
      'Rs.450.00 is debited from your HDFC Bank account ending 0662 towards VPA shop123@ybl (shopname@okaxis) on 15-03-26 at 14:22:10. UPI transaction reference number: 601234567890.';
    const parsed = parseGmailTransactions(emailText, Date.parse('2026-03-15T09:00:00Z'), 'HDFC');
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.merchant).toBe('shopname@okaxis');

    const emailWithGmail =
      'Rs.450.00 is debited from your HDFC Bank account ending 0662 towards VPA shop123@ybl (person@gmail.com) on 15-03-26 at 14:22:10. UPI transaction reference number: 601234567891.';
    const parsedEmail = parseGmailTransactions(
      emailWithGmail,
      Date.parse('2026-03-15T09:00:00Z'),
      'HDFC',
    );
    expect(parsedEmail).toHaveLength(1);
    expect(parsedEmail[0]?.merchant).toBe('VPA');
  });
});

describe('Phase 1C: Shared 7-tier account & credit-card matching parity (SMS == Gmail)', () => {
  const mkAccount = (
    id: string,
    name: string,
    type: Account['type'],
    institutionCode: string | null,
    lastFourDigits: string | null,
    isArchived = false,
  ): Account => ({
    id,
    name,
    type,
    openingBalancePaise: 0,
    creditLimitPaise: type === 'credit_card' ? 10000000 : null,
    isArchived,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    institutionCode,
    institutionName: institutionCode,
    lastFourDigits,
    billingCycleClosingDay: null,
    paymentDueDay: null,
    advanceReminderEnabled: false,
    reminderDaysBefore: 3,
    dueDateReminderEnabled: false,
  });

  const cash = mkAccount('cash-1', 'Cash', 'cash', null, null);
  const hdfcBank = mkAccount('bank-hdfc', 'HDFC Bank', 'bank', 'HDFC', '0662');
  const pixelPlay = mkAccount('cc-pixel', 'HDFC Pixel Play', 'credit_card', 'HDFC', '1234');
  const iciciCoral = mkAccount('cc-coral', 'ICICI Coral', 'credit_card', 'ICICI', '5678');
  const iciciAmazon = mkAccount('cc-amazon', 'ICICI Amazon Pay', 'credit_card', 'ICICI', '9012');
  const accounts = [cash, hdfcBank, pixelPlay, iciciCoral, iciciAmazon];

  const cardCases: {
    label: string;
    institutionCode: string | null;
    lastFour: string | null;
    text: string;
    defaultCardId?: string | null;
    expectedId: string | null;
    expectedStatus: string;
  }[] = [
    {
      label: 'HDFC + 1234 -> Pixel Play',
      institutionCode: 'HDFC',
      lastFour: '1234',
      text: 'Transaction on HDFC card ending 1234',
      expectedId: 'cc-pixel',
      expectedStatus: 'matched',
    },
    {
      label: 'ICICI + 5678 -> Coral',
      institutionCode: 'ICICI',
      lastFour: '5678',
      text: 'Transaction on ICICI card ending 5678',
      expectedId: 'cc-coral',
      expectedStatus: 'matched',
    },
    {
      label: 'ICICI + 9012 -> Amazon Pay',
      institutionCode: 'ICICI',
      lastFour: '9012',
      text: 'Transaction on ICICI card ending 9012',
      expectedId: 'cc-amazon',
      expectedStatus: 'matched',
    },
    {
      label: 'ICICI + no last four/product -> Unresolved (ambiguous)',
      institutionCode: 'ICICI',
      lastFour: null,
      text: 'Transaction on ICICI Credit Card',
      expectedId: null,
      expectedStatus: 'ambiguous',
    },
    {
      label: 'Coral + no conflicting details -> Coral',
      institutionCode: null,
      lastFour: null,
      text: 'Spent Rs 500 on Coral Credit Card',
      expectedId: 'cc-coral',
      expectedStatus: 'matched',
    },
    {
      label: 'Coral + last four 1234 -> Unresolved (conflicting)',
      institutionCode: null,
      lastFour: '1234',
      text: 'Spent Rs 500 on Coral Credit Card ending 1234',
      expectedId: null,
      expectedStatus: 'conflicting',
    },
    {
      label: 'HDFC + last four 5678 -> Unresolved (conflicting)',
      institutionCode: 'HDFC',
      lastFour: '5678',
      text: 'Spent Rs 500 on HDFC Credit Card ending 5678',
      expectedId: null,
      expectedStatus: 'conflicting',
    },
    {
      label: 'Generic card + compatible default -> Default card',
      institutionCode: null,
      lastFour: null,
      text: 'Spent Rs 500 on Credit Card',
      defaultCardId: 'cc-pixel',
      expectedId: 'cc-pixel',
      expectedStatus: 'matched',
    },
    {
      label: 'Generic card + multiple cards and no default -> Unresolved',
      institutionCode: null,
      lastFour: null,
      text: 'Spent Rs 500 on Credit Card',
      defaultCardId: null,
      expectedId: null,
      expectedStatus: 'ambiguous',
    },
  ];

  for (const tc of cardCases) {
    it(`credit card parity: ${tc.label}`, () => {
      const shared = matchCreditCardAccount({
        accounts,
        maskedAccount: tc.lastFour ? `XXXX${tc.lastFour}` : null,
        institutionCode: tc.institutionCode,
        matchText: tc.text,
        defaultCreditCardId: tc.defaultCardId ?? null,
      });
      const smsId = suggestSmsAccountId(accounts, {
        type: 'expense',
        paymentMethod: 'credit_card',
        maskedAccount: tc.lastFour ? `XXXX${tc.lastFour}` : null,
        institutionCode: tc.institutionCode,
        matchText: tc.text,
        defaultCreditCardId: tc.defaultCardId ?? null,
      });
      const gmailId = matchGmailTransactionAccounts(
        accounts,
        {
          occurrence: 0,
          type: 'expense',
          amountPaise: 50000,
          localDate: '2026-12-20',
          localTime: '12:00:00',
          merchant: null,
          paymentMethod: 'credit_card',
          referenceId: null,
          maskedAccount: tc.lastFour ? `XXXX${tc.lastFour}` : null,
          maskedAccounts: tc.lastFour ? [{ lastFour: tc.lastFour, kind: 'card' }] : [],
          institutionCode: tc.institutionCode,
        },
        tc.text,
        { defaultCreditCardId: tc.defaultCardId ?? null },
      ).accountId;

      expect(shared.accountId).toBe(tc.expectedId);
      expect(shared.status).toBe(tc.expectedStatus);
      expect(smsId).toBe(tc.expectedId);
      expect(gmailId).toBe(tc.expectedId);
    });
  }

  it('never uses Cash as fallback for bank or credit-card transactions', () => {
    const bankMatch = matchBankAccount({
      accounts: [cash],
      allowedTypes: ['bank'],
      maskedAccount: null,
      institutionCode: 'HDFC',
      defaultAccountId: cash.id,
    });
    expect(bankMatch.accountId).toBeNull();
    expect(suggestCreditCardAccountId([cash, hdfcBank], null, null, null, cash.id)).toBeNull();
  });

  it('PH1-01: matchBankAccount never returns a credit card even if credit_card is passed in allowedTypes', () => {
    const result = matchBankAccount({
      accounts: [pixelPlay],
      allowedTypes: ['bank', 'cash', 'credit_card'],
      maskedAccount: 'XXXX1234',
      institutionCode: 'HDFC',
      matchText: 'HDFC Pixel Play',
      defaultAccountId: pixelPlay.id,
    });
    expect(result.accountId).toBeNull();

    const untypedGmail = matchGmailTransactionAccounts(
      [pixelPlay],
      {
        occurrence: 0,
        type: 'expense',
        amountPaise: 50000,
        localDate: '2026-12-20',
        localTime: '12:00:00',
        merchant: 'LOCAL SHOP',
        paymentMethod: null,
        referenceId: null,
        maskedAccount: 'XXXX1234',
        maskedAccounts: [],
        institutionCode: 'HDFC',
      },
      'Spent Rs 500 at LOCAL SHOP',
    );
    expect(untypedGmail.accountId).toBeNull();
  });
});

describe('PH1-03: Approved secondary source fingerprint preservation & backup/restore', () => {
  it('preserves secondary Gmail fingerprint alias on approval of SMS-origin row and survives backup/restore', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    const bank = await createAccount(db, {
      name: 'HDFC Savings',
      type: 'bank',
      openingBalancePaise: 500000,
      institutionCode: 'HDFC',
      institutionName: 'HDFC Bank',
      lastFourDigits: '0662',
    });
    const categories = await listCategories(db, 'expense');
    const foodCategoryId = categories[0]!.id;

    // 1. SMS creates pending row
    await createPendingTransaction(db, {
      id: 'ph103-sms-1',
      source: 'sms',
      fingerprint: 'sms-ph103-primary',
      referenceId: '444455556666',
      maskedAccount: 'XXXX0662',
      institutionCode: 'HDFC',
      type: 'expense',
      amountPaise: 32000,
      localDate: '2026-12-24',
      localTime: '11:00:00',
      merchant: 'CAFE@ybl',
      paymentMethod: 'upi',
      categoryId: foodCategoryId,
      accountId: bank.id,
      counterpartyAccountId: null,
      linkedTransactionId: null,
      confidence: 85,
    });

    // 2. Gmail enriches existing pending row (adds pending_tx_fingerprint:gmail:...)
    const enriched = await createPendingTransaction(db, {
      id: 'ph103-gmail-1',
      source: 'email',
      fingerprint: 'gmail:dddddddddddddddddddddddddddddddd',
      referenceId: '444455556666',
      maskedAccount: 'XXXX0662',
      institutionCode: 'HDFC',
      type: 'expense',
      amountPaise: 32000,
      localDate: '2026-12-24',
      localTime: '11:00:15',
      merchant: 'CAFE@ybl',
      paymentMethod: 'upi',
      categoryId: foodCategoryId,
      accountId: bank.id,
      counterpartyAccountId: null,
      linkedTransactionId: null,
      confidence: 0,
    });
    expect(enriched.outcome).toBe('duplicate');

    // 3. User approves pending row
    const approved = await approvePendingTransaction(db, 'ph103-sms-1', {
      type: 'expense',
      amountPaise: 32000,
      localDate: '2026-12-24',
      localTime: '11:00:00',
      merchant: 'CAFE@ybl',
      paymentMethod: 'upi',
      categoryId: foodCategoryId,
      accountId: bank.id,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    });
    expect(approved).toBe('approved');
    const [tx] = await listTransactions(db);
    expect(tx).toBeDefined();

    // Verify source-neutral ledger alias exists
    const aliasRow = await db.get<{ transaction_id: string }>(
      `SELECT transaction_id FROM transaction_fingerprints WHERE fingerprint = ? AND kind = 'ledger_alias'`,
      ['gmail:dddddddddddddddddddddddddddddddd'],
    );
    expect(aliasRow?.transaction_id).toBe(tx!.id);

    // 4. Re-ingest same Gmail fingerprint with NO reference and time > 120s away -> suppressed!
    const reingested = await createPendingTransaction(db, {
      id: 'ph103-gmail-reingest',
      source: 'email',
      fingerprint: 'gmail:dddddddddddddddddddddddddddddddd',
      referenceId: null,
      maskedAccount: 'XXXX0662',
      institutionCode: 'HDFC',
      type: 'expense',
      amountPaise: 32000,
      localDate: '2026-12-24',
      localTime: '18:00:00',
      merchant: 'DIFFERENT LABEL',
      paymentMethod: 'upi',
      categoryId: foodCategoryId,
      accountId: bank.id,
      counterpartyAccountId: null,
      linkedTransactionId: null,
      confidence: 0,
    });
    expect(reingested.outcome).toBe('duplicate');
    expect(await listPendingTransactions(db)).toHaveLength(0);

    // 5. Backup & restore into fresh DB preserves ledger_alias fingerprints and prunes orphans
    await db.run(
      `INSERT INTO transaction_fingerprints (fingerprint, kind, transaction_id, created_at)
       VALUES ('orphan', 'ledger_alias', 'missing-tx-id', '2026-12-24T00:00:00.000Z')`,
    );
    const backup = await createBackup(db);
    const dest = await createSqlJsClient();
    await migrate(dest);
    await seedIfEmpty(dest);
    await restoreBackup(dest, backup, { mode: 'replace', confirmed: true });

    expect(
      await dest.get<{ transaction_id: string }>(
        `SELECT transaction_id FROM transaction_fingerprints WHERE fingerprint = ? AND kind = 'ledger_alias'`,
        ['gmail:dddddddddddddddddddddddddddddddd'],
      ),
    ).toEqual({ transaction_id: tx!.id });
    expect(
      await dest.get(
        `SELECT transaction_id FROM transaction_fingerprints WHERE fingerprint = ? AND kind = 'ledger_alias'`,
        ['orphan'],
      ),
    ).toBeUndefined();

    // Post-restore duplicate suppression still works
    const afterRestore = await createPendingTransaction(dest, {
      id: 'ph103-gmail-after-restore',
      source: 'email',
      fingerprint: 'gmail:dddddddddddddddddddddddddddddddd',
      referenceId: null,
      maskedAccount: 'XXXX0662',
      institutionCode: 'HDFC',
      type: 'expense',
      amountPaise: 32000,
      localDate: '2026-12-24',
      localTime: '19:00:00',
      merchant: 'OTHER',
      paymentMethod: 'upi',
      categoryId: foodCategoryId,
      accountId: bank.id,
      counterpartyAccountId: null,
      linkedTransactionId: null,
      confidence: 0,
    });
    expect(afterRestore.outcome).toBe('duplicate');
  });

  it('preserves secondary SMS fingerprint alias on approval of Gmail-origin row', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    const bank = await createAccount(db, {
      name: 'ICICI Savings',
      type: 'bank',
      openingBalancePaise: 500000,
      institutionCode: 'ICICI',
      institutionName: 'ICICI Bank',
      lastFourDigits: '9001',
    });
    const categories = await listCategories(db, 'expense');
    const foodCategoryId = categories[0]!.id;

    await createPendingTransaction(db, {
      id: 'ph103b-gmail-1',
      source: 'email',
      fingerprint: 'gmail:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
      referenceId: '112233445566',
      maskedAccount: 'XXXX9001',
      institutionCode: 'ICICI',
      type: 'expense',
      amountPaise: 15000,
      localDate: '2026-12-25',
      localTime: '08:00:00',
      merchant: 'BAKERY',
      paymentMethod: 'upi',
      categoryId: foodCategoryId,
      accountId: bank.id,
      counterpartyAccountId: null,
      linkedTransactionId: null,
      confidence: 0,
    });
    await createPendingTransaction(db, {
      id: 'ph103b-sms-1',
      source: 'sms',
      fingerprint: 'sms-ph103b-secondary',
      referenceId: '112233445566',
      maskedAccount: 'XXXX9001',
      institutionCode: 'ICICI',
      type: 'expense',
      amountPaise: 15000,
      localDate: '2026-12-25',
      localTime: '08:00:10',
      merchant: 'BAKERY',
      paymentMethod: 'upi',
      categoryId: foodCategoryId,
      accountId: bank.id,
      counterpartyAccountId: null,
      linkedTransactionId: null,
      confidence: 85,
    });
    await approvePendingTransaction(db, 'ph103b-gmail-1', {
      type: 'expense',
      amountPaise: 15000,
      localDate: '2026-12-25',
      localTime: '08:00:00',
      merchant: 'BAKERY',
      paymentMethod: 'upi',
      categoryId: foodCategoryId,
      accountId: bank.id,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    });

    const smsAfterApprove = await createPendingTransaction(db, {
      id: 'ph103b-sms-after',
      source: 'sms',
      fingerprint: 'sms-ph103b-secondary',
      referenceId: null,
      maskedAccount: 'XXXX9001',
      institutionCode: 'ICICI',
      type: 'expense',
      amountPaise: 15000,
      localDate: '2026-12-25',
      localTime: '17:00:00',
      merchant: 'OTHER',
      paymentMethod: 'upi',
      categoryId: foodCategoryId,
      accountId: bank.id,
      counterpartyAccountId: null,
      linkedTransactionId: null,
      confidence: 85,
    });
    expect(smsAfterApprove.outcome).toBe('duplicate');
    expect(await listPendingTransactions(db)).toHaveLength(0);
  });
});
