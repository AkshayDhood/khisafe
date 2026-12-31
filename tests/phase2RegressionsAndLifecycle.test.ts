import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import type { DbClient } from '../src/core/database/connection/adapter';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import { createAccount } from '../src/core/database/repositories/accounts';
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
import { setSetting } from '../src/core/database/repositories/settings';
import {
  approvePendingTransaction,
  autoAddSmsTransaction,
  createPendingTransaction,
  listPendingTransactions,
  rejectPendingTransaction,
} from '../src/core/database/repositories/smsReview';
import {
  deleteTransaction,
  listTransactions,
} from '../src/core/database/repositories/transactions';
import { createBackup, restoreBackup } from '../src/services/backup/backup';
import { matchBankAccount } from '../src/shared/utils/accountMatcher';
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
      referenceHmac: pad('c1'),
      legacyReferenceHash: pad('d2'),
    };
  },
}));

describe('PH2-01 — Clear Finance Data alias cleanup regression', () => {
  let db: DbClient;
  let bankId: string;
  let catId: string;

  beforeEach(async () => {
    db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    bankId = (
      await createAccount(db, {
        name: 'HDFC Savings',
        type: 'bank',
        openingBalancePaise: 50000,
        institutionCode: 'HDFC',
        lastFourDigits: '1234',
      })
    ).id;
    catId = (await listCategories(db, 'expense'))[0]!.id;
  });

  it('clears pending records, pending aliases, and finance settings while preserving app preferences', async () => {
    await setSetting(db, 'theme_mode', 'dark');
    await db.run(
      `INSERT INTO pending_transaction_sources (pending_transaction_id, source, created_at)
       VALUES ('p1', 'sms', '2026-12-10T00:00:00.000Z'),
              ('p1', 'email', '2026-12-10T00:00:00.000Z')`,
    );
    await db.run(
      `INSERT INTO pending_transaction_fingerprints (fingerprint, pending_transaction_id, created_at)
       VALUES ('fp-old', 'p1', '2026-12-10T00:00:00.000Z')`,
    );
    await setSetting(db, 'overall_monthly_budget_2026-12', '100000');

    await clearAllFinanceData(db);

    const remainingSources = await db.all('SELECT * FROM pending_transaction_sources');
    const remainingFingerprints = await db.all('SELECT * FROM pending_transaction_fingerprints');
    const remainingBudget = await db.all<{ key: string }>(
      `SELECT key FROM app_settings WHERE key = 'overall_monthly_budget_2026-12'`,
    );
    expect(remainingSources).toHaveLength(0);
    expect(remainingFingerprints).toHaveLength(0);
    expect(remainingBudget).toHaveLength(0);
    const theme = await db.get<{ value: string }>('SELECT value FROM app_settings WHERE key = ?', [
      'theme_mode',
    ]);
    expect(theme?.value).toBe('dark');
  });

  it('PH2-01: removes ledger_tx_fingerprint:* entries on clearAllFinanceData and is idempotent', async () => {
    await createPendingTransaction(db, {
      id: 'p-sms-alias',
      source: 'sms',
      fingerprint: 'fp-sms-1',
      referenceId: 'UTR123456789',
      maskedAccount: 'XXXX1234',
      institutionCode: 'HDFC',
      type: 'expense',
      amountPaise: 25000,
      localDate: '2026-12-10',
      localTime: '12:00:00',
      merchant: 'Swiggy',
      paymentMethod: 'upi',
      categoryId: catId,
      accountId: bankId,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    });
    await createPendingTransaction(db, {
      id: 'p-email-alias',
      source: 'email',
      fingerprint: 'fp-email-1',
      referenceId: 'UTR123456789',
      maskedAccount: 'XXXX1234',
      institutionCode: 'HDFC',
      type: 'expense',
      amountPaise: 25000,
      localDate: '2026-12-10',
      localTime: '12:00:05',
      merchant: 'Swiggy',
      paymentMethod: 'upi',
      categoryId: catId,
      accountId: bankId,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    });
    await approvePendingTransaction(db, 'p-sms-alias', {
      type: 'expense',
      amountPaise: 25000,
      localDate: '2026-12-10',
      localTime: '12:00:00',
      merchant: 'Swiggy',
      paymentMethod: 'upi',
      categoryId: catId,
      accountId: bankId,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    });

    const before = await db.all<{ fingerprint: string }>(
      `SELECT fingerprint FROM transaction_fingerprints WHERE kind = 'ledger_alias'`,
    );
    expect(before.length).toBeGreaterThan(0);

    await clearAllFinanceData(db);

    const after = await db.all<{ fingerprint: string }>(
      `SELECT fingerprint FROM transaction_fingerprints WHERE kind = 'ledger_alias'`,
    );
    expect(after).toHaveLength(0);

    // Repeated Clear Finance calls are safe
    await expect(clearAllFinanceData(db)).resolves.toBeUndefined();
  });
});

describe('PH2-02 — Institution conflict during Priority 4 account-name refinement', () => {
  const makeAccount = (overrides: Partial<Account>): Account => ({
    id: 'acc-1',
    name: 'Salary Saver',
    type: 'bank',
    openingBalancePaise: 0,
    creditLimitPaise: null,
    billingCycleClosingDay: null,
    paymentDueDay: null,
    advanceReminderEnabled: false,
    reminderDaysBefore: 0,
    dueDateReminderEnabled: false,
    institutionCode: 'HDFC',
    institutionName: 'HDFC Bank',
    lastFourDigits: null,
    isArchived: false,
    createdAt: '',
    updatedAt: '',
    ...overrides,
  });

  it('matches when institution matches and account name matches', () => {
    const accounts = [
      makeAccount({ id: 'hdfc-1', name: 'Primary', institutionCode: 'HDFC' }),
      makeAccount({ id: 'hdfc-2', name: 'Travel Fund', institutionCode: 'HDFC' }),
    ];
    const result = matchBankAccount({
      accounts,
      allowedTypes: ['bank'],
      maskedAccount: null,
      institutionCode: 'HDFC',
      matchText: 'transfer to Travel Fund',
    });
    expect(result.accountId).toBe('hdfc-2');
    expect(result.reason).toBe('context_name');
  });

  it('matches uniquely when institution is absent and account name matches', () => {
    const accounts = [
      makeAccount({ id: 'b1', name: 'Household', institutionCode: 'HDFC' }),
      makeAccount({ id: 'b2', name: 'Travel Fund', institutionCode: 'ICICI' }),
    ];
    const result = matchBankAccount({
      accounts,
      allowedTypes: ['bank'],
      maskedAccount: null,
      institutionCode: null,
      matchText: 'paid from Household',
    });
    expect(result.accountId).toBe('b1');
    expect(result.reason).toBe('context_name');
  });

  it('remains unresolved when multiple accounts share the same name', () => {
    const accounts = [
      makeAccount({ id: 'b1', name: 'Salary', institutionCode: 'HDFC' }),
      makeAccount({ id: 'b2', name: 'Salary', institutionCode: 'ICICI' }),
    ];
    const result = matchBankAccount({
      accounts,
      allowedTypes: ['bank'],
      maskedAccount: null,
      institutionCode: null,
      matchText: 'Salary account debit',
    });
    expect(result.accountId).toBeNull();
    expect(result.status).toBe('ambiguous');
  });

  it('does not fall back to an incompatible default bank account when institution conflicts', () => {
    const accounts = [
      makeAccount({ id: 'hdfc-1', name: 'Main Bank', institutionCode: 'HDFC' }),
      makeAccount({ id: 'icici-1', name: 'Other Bank', institutionCode: 'ICICI' }),
    ];
    const result = matchBankAccount({
      accounts,
      allowedTypes: ['bank'],
      maskedAccount: 'XXXX9999',
      institutionCode: 'SBI',
      defaultAccountId: 'hdfc-1',
    });
    expect(result.accountId).toBeNull();
    expect(result.status).toBe('conflicting');
  });

  it('PH2-02: must NOT override an explicit institution conflict with a weaker account-name match', () => {
    const accounts = [
      makeAccount({ id: 'hdfc-1', name: 'Salary Saver', institutionCode: 'HDFC' }),
      makeAccount({ id: 'icici-1', name: 'Daily Spend', institutionCode: 'ICICI' }),
    ];
    const result = matchBankAccount({
      accounts,
      allowedTypes: ['bank'],
      maskedAccount: null,
      institutionCode: 'SBI',
      matchText: 'Debit from Salary Saver account',
    });
    expect(result.accountId).toBeNull();
  });
});

describe('Pending transaction lifecycle, fingerprint aliases, and orphan handling', () => {
  let db: DbClient;
  let bankId: string;
  let catId: string;

  beforeEach(async () => {
    db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    bankId = (
      await createAccount(db, {
        name: 'HDFC Bank',
        type: 'bank',
        openingBalancePaise: 100000,
        institutionCode: 'HDFC',
        lastFourDigits: '0662',
      })
    ).id;
    catId = (await listCategories(db, 'expense'))[0]!.id;
  });

  it('concurrent approvals create exactly one ledger transaction', async () => {
    await createPendingTransaction(db, {
      id: 'p-concurrent',
      source: 'sms',
      fingerprint: 'fp-concurrent-1',
      referenceId: 'UTR999888777',
      maskedAccount: 'XXXX0662',
      institutionCode: 'HDFC',
      type: 'expense',
      amountPaise: 15000,
      localDate: '2026-12-15',
      localTime: '10:00:00',
      merchant: 'Zomato',
      paymentMethod: 'upi',
      categoryId: catId,
      accountId: bankId,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    });

    const input = {
      type: 'expense' as const,
      amountPaise: 15000,
      localDate: '2026-12-15',
      localTime: '10:00:00',
      merchant: 'Zomato',
      paymentMethod: 'upi' as const,
      categoryId: catId,
      accountId: bankId,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    };

    const outcomes = await Promise.allSettled([
      approvePendingTransaction(db, 'p-concurrent', input),
      approvePendingTransaction(db, 'p-concurrent', input),
    ]);

    const fulfilled = outcomes.filter((o) => o.status === 'fulfilled');
    expect(fulfilled).toHaveLength(1);
    expect(await listTransactions(db)).toHaveLength(1);
    expect(await listPendingTransactions(db)).toHaveLength(0);
  });

  it('fingerprint aliases survive backup/restore, ignore orphans, and allow re-ingestion after ledger delete', async () => {
    await createPendingTransaction(db, {
      id: 'p-life-1',
      source: 'sms',
      fingerprint: 'fp-life-sms',
      referenceId: 'UTR555666777',
      maskedAccount: 'XXXX0662',
      institutionCode: 'HDFC',
      type: 'expense',
      amountPaise: 30000,
      localDate: '2026-12-16',
      localTime: '11:00:00',
      merchant: 'Amazon',
      paymentMethod: 'upi',
      categoryId: catId,
      accountId: bankId,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    });
    await createPendingTransaction(db, {
      id: 'p-life-2',
      source: 'email',
      fingerprint: 'fp-life-email',
      referenceId: 'UTR555666777',
      maskedAccount: 'XXXX0662',
      institutionCode: 'HDFC',
      type: 'expense',
      amountPaise: 30000,
      localDate: '2026-12-16',
      localTime: '11:00:04',
      merchant: 'Amazon',
      paymentMethod: 'upi',
      categoryId: catId,
      accountId: bankId,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    });
    await approvePendingTransaction(db, 'p-life-1', {
      type: 'expense',
      amountPaise: 30000,
      localDate: '2026-12-16',
      localTime: '11:00:00',
      merchant: 'Amazon',
      paymentMethod: 'upi',
      categoryId: catId,
      accountId: bankId,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    });

    // Plant an orphan alias pointing to a non-existent transaction ID
    await db.run(
      `INSERT INTO transaction_fingerprints (fingerprint, kind, transaction_id, created_at)
       VALUES ('fp-orphan', 'ledger_alias', 'non-existent-tx-id', '2026-12-10T00:00:00.000Z')`,
    );

    // Backup and restore into fresh DB
    const backup = await createBackup(db);
    const freshDb = await createSqlJsClient();
    await migrate(freshDb);
    await seedIfEmpty(freshDb);
    await restoreBackup(freshDb, backup);
    const restoredCatId = (await listCategories(freshDb, 'expense'))[0]!.id;
    const restoredBank = (await listTransactions(freshDb))[0]?.accountId ?? bankId;

    // Secondary alias still suppresses re-ingestion after restore
    const reingestBlocked = await createPendingTransaction(freshDb, {
      id: 'p-life-reingest-blocked',
      source: 'email',
      fingerprint: 'fp-life-email',
      referenceId: null,
      maskedAccount: 'XXXX0662',
      institutionCode: 'HDFC',
      type: 'expense',
      amountPaise: 30000,
      localDate: '2026-12-16',
      localTime: '11:00:04',
      merchant: 'Amazon',
      paymentMethod: 'upi',
      categoryId: restoredCatId,
      accountId: restoredBank,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    });
    expect(reingestBlocked.outcome).toBe('duplicate');

    // Orphan alias is ignored and does NOT suppress new ingestion
    const orphanNotBlocked = await createPendingTransaction(freshDb, {
      id: 'p-orphan-check',
      source: 'sms',
      fingerprint: 'fp-orphan',
      referenceId: null,
      maskedAccount: 'XXXX0662',
      institutionCode: 'HDFC',
      type: 'expense',
      amountPaise: 9999,
      localDate: '2026-12-17',
      localTime: '15:00:00',
      merchant: 'Flipkart',
      paymentMethod: 'upi',
      categoryId: restoredCatId,
      accountId: restoredBank,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    });
    expect(orphanNotBlocked.outcome).toBe('inserted');

    // Deleting the approved ledger transaction allows re-ingestion of its secondary alias
    const tx = (await listTransactions(freshDb))[0]!;
    await deleteTransaction(freshDb, tx.id);
    const afterDelete = await createPendingTransaction(freshDb, {
      id: 'p-after-delete',
      source: 'email',
      fingerprint: 'fp-life-email',
      referenceId: null,
      maskedAccount: 'XXXX0662',
      institutionCode: 'HDFC',
      type: 'expense',
      amountPaise: 30000,
      localDate: '2026-12-16',
      localTime: '11:00:04',
      merchant: 'Amazon',
      paymentMethod: 'upi',
      categoryId: restoredCatId,
      accountId: restoredBank,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    });
    expect(afterDelete.outcome).toBe('inserted');
  });

  it('sms_auto_added fingerprint marker suppresses auto-add re-ingestion', async () => {
    await db.run(
      `INSERT INTO transaction_fingerprints (fingerprint, kind, transaction_id, created_at)
       VALUES ('legacy-fp-1', 'sms_auto_added', '1', '2026-12-18T00:00:00.000Z')`,
    );
    const created = await autoAddSmsTransaction(db, 'legacy-fp-1', {
      type: 'expense',
      amountPaise: 1000,
      localDate: '2026-12-18',
      localTime: '09:00:00',
      merchant: 'Tea Shop',
      paymentMethod: 'upi',
      categoryId: catId,
      accountId: bankId,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    });
    expect(created).toBeNull();
    expect(await listTransactions(db)).toHaveLength(0);
  });

  it('rejected pending tombstone stays hidden and does not suppress a different transaction', async () => {
    await createPendingTransaction(db, {
      id: 'p-rej',
      source: 'sms',
      fingerprint: 'fp-rej-1',
      referenceId: 'REF111',
      maskedAccount: 'XXXX0662',
      institutionCode: 'HDFC',
      type: 'expense',
      amountPaise: 5000,
      localDate: '2026-12-18',
      localTime: '10:00:00',
      merchant: 'Store A',
      paymentMethod: 'upi',
      categoryId: catId,
      accountId: bankId,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    });
    await rejectPendingTransaction(db, 'p-rej');
    expect(await listPendingTransactions(db)).toHaveLength(0);

    const different = await createPendingTransaction(db, {
      id: 'p-diff',
      source: 'sms',
      fingerprint: 'fp-diff-2',
      referenceId: 'REF222',
      maskedAccount: 'XXXX0662',
      institutionCode: 'HDFC',
      type: 'expense',
      amountPaise: 5000,
      localDate: '2026-12-18',
      localTime: '10:00:00',
      merchant: 'Store B',
      paymentMethod: 'upi',
      categoryId: catId,
      accountId: bankId,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    });
    expect(different.outcome).toBe('inserted');
  });
});

describe('pendingTransactionIdentity direct boundary tests', () => {
  const baseRow: CrossSourceRow = {
    id: 'r1',
    local_time: '12:00:00',
    merchant: 'swiggy',
    account_id: 'acc-1',
    masked_account: 'XXXX1234',
    institution_code: 'HDFC',
    reference_hmac: null,
  };
  const baseIncoming: CrossSourceCandidate = {
    type: 'expense',
    amountPaise: 10000,
    localDate: '2026-12-20',
    localTime: '12:00:00',
    merchant: 'swiggy',
    accountId: 'acc-1',
    maskedAccount: 'XXXX1234',
    institutionCode: 'HDFC',
    referenceHmac: null,
  };

  it('normalizes institution codes, last-four digits, merchants, and times', () => {
    expect(normalizeInstitutionIdentity(' hdfc bank! ')).toBe('HDFC_BANK');
    expect(extractMaskedLastFour('XX1234')).toBe('1234');
    expect(extractMaskedLastFour('12')).toBeNull();
    expect(normalizeMerchantIdentity('  Q598015619@YBL. ')).toBe('q598015619@ybl');
    expect(parseTimeToSeconds('01:02:03')).toBe(3723);
    expect(parseTimeToSeconds('25:00')).toBeNull();
  });

  it('enforces exact time tolerance boundary (120s matches, 121s rejects)', () => {
    expect(CROSS_SOURCE_TIME_TOLERANCE_SECONDS).toBe(120);
    expect(matchCrossSourceRow(baseRow, { ...baseIncoming, localTime: '12:02:00' })).toBe(
      'normalized_identity',
    );
    expect(matchCrossSourceRow(baseRow, { ...baseIncoming, localTime: '12:02:01' })).toBeNull();
  });

  it('rejects conflicting reference hashes, institution, account, last-four, or distinct VPAs', () => {
    expect(
      matchCrossSourceRow(
        { ...baseRow, reference_hmac: 'aaa' },
        { ...baseIncoming, referenceHmac: 'bbb' },
      ),
    ).toBeNull();
    expect(matchCrossSourceRow(baseRow, { ...baseIncoming, institutionCode: 'ICICI' })).toBeNull();
    expect(matchCrossSourceRow(baseRow, { ...baseIncoming, accountId: 'acc-2' })).toBeNull();
    expect(matchCrossSourceRow(baseRow, { ...baseIncoming, maskedAccount: 'XXXX9999' })).toBeNull();
    expect(
      matchCrossSourceRow(
        { ...baseRow, merchant: 'shop@ybl' },
        { ...baseIncoming, merchant: 'shop@oksbi' },
      ),
    ).toBeNull();
  });

  it('matches VPA with its local part and supports whole-token merchant prefix matching', () => {
    expect(
      matchCrossSourceRow(
        { ...baseRow, merchant: 'q598015619@ybl' },
        { ...baseIncoming, merchant: 'q598015619' },
      ),
    ).toBe('normalized_identity');
    expect(
      matchCrossSourceRow(
        { ...baseRow, merchant: 'swiggy' },
        { ...baseIncoming, merchant: 'SWIGGY BANGALORE' },
      ),
    ).toBe('normalized_identity');
    expect(
      matchCrossSourceRow(
        { ...baseRow, account_id: null, masked_account: null },
        { ...baseIncoming, accountId: null, maskedAccount: null },
      ),
    ).toBe('safe_fallback');
    // Amount/date alone without merchant or time must NEVER merge
    expect(
      matchCrossSourceRow(
        { ...baseRow, local_time: null, merchant: null },
        { ...baseIncoming, localTime: null, merchant: null },
      ),
    ).toBeNull();
  });
});
