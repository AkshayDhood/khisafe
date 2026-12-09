import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { DbClient } from '../src/core/database/connection/adapter';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import { skipBankAccountOnboarding } from '../src/features/onboarding/services/bankOnboardingService';
import { listAccounts } from '../src/core/database/repositories/accounts';
import { listCategories } from '../src/core/database/repositories/categories';
import {
  getAppSettings,
  setSmsAutoAddTransactionsEnabled,
  setSmsDetectionEnabled,
} from '../src/core/database/repositories/settings';
import {
  autoAddSmsTransaction,
  confirmPendingSmsTransaction,
  deletePendingSmsTransaction,
  listPendingSmsTransactions,
  type ConfirmPendingSmsInput,
} from '../src/core/database/repositories/smsReview';
import { createCustomSmsRule } from '../src/core/database/repositories/smsRules';
import { listTransactions } from '../src/core/database/repositories/transactions';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import {
  pendingSmsReviewCount,
  shouldShowPendingSmsReview,
} from '../src/features/sms-import/utils/smsReviewNavigation';
import { getNotificationRoute } from '../src/navigation/notificationRouting';

jest.mock('../src/services/referenceFingerprint', () => ({
  fingerprintReference: async () => ({
    referenceHmac: 'd'.repeat(64),
    legacyReferenceHash: 'e'.repeat(64),
  }),
}));

describe('Auto Add SMS transactions', () => {
  let db: DbClient;
  let input: ConfirmPendingSmsInput;

  beforeEach(async () => {
    db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    await skipBankAccountOnboarding(db);
    const bank = (await listAccounts(db)).find((account) => account.type === 'bank')!;
    const category = (await listCategories(db)).find(
      (candidate) => candidate.kind === 'expense' && !candidate.isArchived,
    )!;
    input = {
      type: 'expense',
      amountPaise: 85000,
      localDate: '2025-01-02',
      localTime: '10:15',
      merchant: 'Test merchant',
      paymentMethod: 'upi',
      categoryId: category.id,
      accountId: bank.id,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    };
  });

  it('1. Auto Add default OFF', async () => {
    const settings = await getAppSettings(db);
    expect(settings.smsAutoAddTransactionsEnabled).toBe(false);
  });

  it('2. SMS Parser OFF forces Auto Add OFF', async () => {
    // When SMS parser is OFF, setting Auto Add to true must keep it OFF
    await setSmsDetectionEnabled(db, false);
    await setSmsAutoAddTransactionsEnabled(db, true);
    const settings = await getAppSettings(db);
    expect(settings.smsDetectionEnabled).toBe(false);
    expect(settings.smsAutoAddTransactionsEnabled).toBe(false);
  });

  it('3. Auto Add OFF preserves pending creation', async () => {
    await insertPendingSms(db, 'pending-mode-fingerprint');

    expect(await listPendingSmsTransactions(db)).toHaveLength(1);
    expect(await listTransactions(db)).toHaveLength(0);
    expect(shouldShowPendingSmsReview(true)).toBe(true);
  });

  it('4. Auto Add ON creates a normal transaction', async () => {
    await setSmsDetectionEnabled(db, true);
    await setSmsAutoAddTransactionsEnabled(db, true);
    expect((await getAppSettings(db)).smsAutoAddTransactionsEnabled).toBe(true);

    const created = await autoAddSmsTransaction(
      db,
      'auto-mode-fingerprint-create',
      input,
      'RAW-AUTO-ADD-REFERENCE-123456',
    );
    expect(created).not.toBeNull();

    const transactions = await listTransactions(db);
    expect(transactions).toMatchObject([
      {
        type: 'expense',
        amountPaise: 85000,
        merchant: 'Test merchant',
        accountId: input.accountId,
        categoryId: input.categoryId,
      },
    ]);
    expect(
      await db.get<{
        sms_fingerprint: string;
        sms_reference_hash: string | null;
        reference_hmac: string | null;
        dedupe_key: string | null;
      }>(
        `SELECT sms_fingerprint, sms_reference_hash, reference_hmac, dedupe_key
         FROM transactions WHERE id = ?`,
        [created!.id],
      ),
    ).toEqual({
      sms_fingerprint: 'auto-mode-fingerprint-create',
      sms_reference_hash: 'e'.repeat(64),
      reference_hmac: 'd'.repeat(64),
      dedupe_key: `ref:${'d'.repeat(64)}`,
    });
  });

  it('5. Auto Add ON does not create pending entries', async () => {
    await setSmsDetectionEnabled(db, true);
    await setSmsAutoAddTransactionsEnabled(db, true);
    await autoAddSmsTransaction(db, 'auto-mode-fingerprint-no-pending', input);

    expect(await listPendingSmsTransactions(db)).toHaveLength(0);
  });

  it('6. Customer SMS rules continue working', async () => {
    const otherExpenseCategory = (await listCategories(db)).find(
      (category) =>
        category.kind === 'expense' && !category.isArchived && category.id !== input.categoryId,
    );
    expect(otherExpenseCategory).toBeDefined();
    await createCustomSmsRule(db, {
      name: 'Test merchant rule',
      keyword: 'Test merchant',
      matchType: 'exact',
      categoryId: otherExpenseCategory!.id,
      transactionType: 'expense',
      priority: 200,
      isEnabled: true,
    });

    await autoAddSmsTransaction(db, 'custom-rule-fingerprint', {
      ...input,
      categoryId: otherExpenseCategory!.id,
    });

    expect(await listTransactions(db)).toMatchObject([
      { categoryId: otherExpenseCategory!.id, merchant: 'Test merchant' },
    ]);
  });

  it('7. Existing pending entries remain untouched', async () => {
    await insertPendingSms(db, 'existing-pending-fingerprint');
    const before = await listPendingSmsTransactions(db);

    await setSmsDetectionEnabled(db, true);
    await setSmsAutoAddTransactionsEnabled(db, true);

    const after = await listPendingSmsTransactions(db);
    expect(after).toEqual(before);
  });

  it('8. Pending SMS review visibility depends on SMS permission across all 4 combinations', () => {
    const matrix = [
      { smsPermission: true, autoAdd: true, expected: true },
      { smsPermission: true, autoAdd: false, expected: true },
      { smsPermission: false, autoAdd: true, expected: false },
      { smsPermission: false, autoAdd: false, expected: false },
    ];
    for (const row of matrix) {
      expect(shouldShowPendingSmsReview(row.smsPermission)).toBe(row.expected);
    }
  });

  it('9. Pending SMS count reflects pending and dismissed records, not accepted items', async () => {
    expect(pendingSmsReviewCount(await listPendingSmsTransactions(db))).toBe(0);

    await insertPendingSms(db, 'pending-count-1');
    await insertPendingSms(db, 'pending-count-2');
    await insertPendingSms(db, 'pending-count-3');
    expect(pendingSmsReviewCount(await listPendingSmsTransactions(db))).toBe(3);

    await confirmPendingSmsTransaction(db, 'pending-count-1', input);
    expect(pendingSmsReviewCount(await listPendingSmsTransactions(db))).toBe(2);

    await deletePendingSmsTransaction(db, 'pending-count-2');
    expect(pendingSmsReviewCount(await listPendingSmsTransactions(db))).toBe(1);
  });

  it('12. Auto Add notification redirects to Transactions', () => {
    expect(getNotificationRoute({ type: 'bank_sms_transaction_added' })).toBe('/transactions');
  });

  it('13. Existing pending notification redirects to Pending SMS Review', () => {
    expect(getNotificationRoute({ type: 'bank_sms_transaction', id: 'pending-1' })).toEqual({
      pathname: '/pending-transactions',
      params: { id: 'pending-1' },
    });
    expect(getNotificationRoute({ type: 'bank_sms_transaction' })).toBe('/pending-transactions');
    expect(
      getNotificationRoute({ type: 'bank_sms_transaction', pendingSmsId: 'pending-2' }),
    ).toEqual({
      pathname: '/pending-transactions',
      params: { id: 'pending-2' },
    });
  });

  it('14. SMS Parser OFF resets persisted Auto Add', async () => {
    await setSmsDetectionEnabled(db, true);
    await setSmsAutoAddTransactionsEnabled(db, true);
    expect((await getAppSettings(db)).smsAutoAddTransactionsEnabled).toBe(true);

    await setSmsDetectionEnabled(db, false);

    const rawRow = await db.get<{ value: string }>(
      "SELECT value FROM app_settings WHERE key = 'sms_auto_add_transactions_enabled'",
    );
    expect(rawRow?.value).toBe('0');
    expect((await getAppSettings(db)).smsAutoAddTransactionsEnabled).toBe(false);
  });

  it('preserves exact fingerprint duplicate protection in Auto Add mode', async () => {
    await setSmsDetectionEnabled(db, true);
    await setSmsAutoAddTransactionsEnabled(db, true);
    await autoAddSmsTransaction(db, 'same-sms-fingerprint', input);
    await autoAddSmsTransaction(db, 'same-sms-fingerprint', input);

    expect(await listTransactions(db)).toHaveLength(1);
    expect(await listPendingSmsTransactions(db)).toHaveLength(0);
  });
});

async function insertPendingSms(db: DbClient, fingerprint: string): Promise<void> {
  const timestamp = '2025-01-02T10:15:00.000Z';
  await db.run(
    `INSERT INTO pending_transactions (
      id, fingerprint, reference_id, masked_account, suggested_type, amount_paise,
      local_date, local_time, transaction_datetime, merchant, payment_method, confidence,
      category_id, account_id, counterparty_account_id, linked_transaction_id, status,
      transaction_id, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      fingerprint,
      fingerprint,
      'XXXX1234',
      'XXXX1234',
      'expense',
      85000,
      '2025-01-02',
      '10:15',
      '2025-01-02T10:15:00',
      'Test merchant',
      'upi',
      90,
      null,
      null,
      null,
      null,
      'pending',
      null,
      timestamp,
      timestamp,
    ],
  );
}
