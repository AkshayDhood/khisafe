import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { incomeExpenseTotals } from '../src/features/home/services/accounting';
import { parseRupeeInput } from '../src/shared/utils/money';
import { formatDisplayDate, parseDateInput } from '../src/shared/utils/dates';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import type { DbClient } from '../src/core/database/connection/adapter';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import {
  autoAddSmsTransaction,
  approvePendingTransaction,
  createPendingTransaction,
  rejectPendingTransaction,
  listPendingTransactions,
  scrubPendingTransactionData,
  updatePendingTransaction,
} from '../src/core/database/repositories/smsReview';
import { setSmsDetectionEnabled, getAppSettings } from '../src/core/database/repositories/settings';
import {
  createTransaction,
  listTransactions,
  updateTransaction,
} from '../src/core/database/repositories/transactions';
import { createAccount, listAccounts } from '../src/core/database/repositories/accounts';
import { listCategories } from '../src/core/database/repositories/categories';
import { createBackup, restoreBackup } from '../src/services/backup/backup';
import {
  detectSmsPaymentMethod,
  suggestSmsAccountId,
} from '../src/features/sms-import/services/smsAccountSuggestion';
import { serializeSqliteWrite } from '../src/core/database/connection/sqliteBusy';
import { skipBankAccountOnboarding } from '../src/features/onboarding/services/bankOnboardingService';

jest.mock('../src/services/referenceFingerprint', () => ({
  fingerprintReference: async (reference: string) => {
    const normalized = reference.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (normalized === 'RAWREFERENCE123456') {
      return { referenceHmac: 'a'.repeat(64), legacyReferenceHash: 'b'.repeat(64) };
    }
    if (normalized === 'LEGACYREFERENCE') {
      return { referenceHmac: 'c'.repeat(64), legacyReferenceHash: 'b'.repeat(64) };
    }
    if (normalized === 'UNFINGERPRINTABLE') {
      return { referenceHmac: null, legacyReferenceHash: null };
    }
    return { referenceHmac: 'd'.repeat(64), legacyReferenceHash: 'e'.repeat(64) };
  },
}));

describe('local SMS transaction review', () => {
  let db: DbClient;

  beforeEach(async () => {
    db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    await skipBankAccountOnboarding(db);
    await createAccount(db, {
      name: 'Test Card',
      type: 'credit_card',
      openingBalancePaise: 0,
    });
  });

  it('serializes independent SQLite writers across clients', async () => {
    let activeWriters = 0;
    let maximumConcurrentWriters = 0;
    await Promise.all(
      Array.from({ length: 5 }, () =>
        serializeSqliteWrite(async () => {
          activeWriters += 1;
          maximumConcurrentWriters = Math.max(maximumConcurrentWriters, activeWriters);
          await Promise.resolve();
          activeWriters -= 1;
        }),
      ),
    );
    expect(maximumConcurrentWriters).toBe(1);
  });

  it('deduplicates a shared HMAC reference across pending sources without storing raw references', async () => {
    const accounts = await listAccounts(db);
    const accountId = accounts.find((item) => item.type === 'bank')?.id ?? accounts[0].id;
    const shared = {
      type: 'expense' as const,
      amountPaise: 12550,
      localDate: '2026-10-12',
      localTime: '12:30:00',
      merchant: 'Synthetic Store',
      paymentMethod: 'upi' as const,
      categoryId: null,
      accountId,
      counterpartyAccountId: null,
      linkedTransactionId: null,
      referenceId: 'RAW-REFERENCE-123456',
    };

    await expect(
      createPendingTransaction(db, {
        ...shared,
        id: 'email-pending',
        source: 'email',
        fingerprint: 'email-message-fingerprint',
      }),
    ).resolves.toMatchObject({ outcome: 'inserted', id: 'email-pending' });
    await expect(
      createPendingTransaction(db, {
        ...shared,
        id: 'sms-pending',
        source: 'sms',
        fingerprint: 'sms-message-fingerprint',
      }),
    ).resolves.toMatchObject({ outcome: 'duplicate', id: 'email-pending' });

    const [pending] = await listPendingTransactions(db);
    expect(pending).toMatchObject({
      source: 'sms',
      sources: ['email', 'sms'],
      referenceHmac: 'a'.repeat(64),
      referenceId: 'XXXX3456',
    });
    expect(pending.referenceId).not.toContain('RAW-REFERENCE');
  });

  it('sanitizes merchant identifiers at pending, update, approval, and auto-add boundaries', async () => {
    const accountId = (await listAccounts(db)).find((item) => item.type === 'bank')?.id;
    const categoryId = (await listCategories(db)).find(
      (item) => item.kind === 'expense' && !item.isArchived,
    )?.id;
    if (!accountId || !categoryId) throw new Error('Expected seeded bank account and category');

    await createPendingTransaction(db, {
      id: 'merchant-sanitization-pending',
      source: 'sms',
      fingerprint: 'merchant-sanitization-pending-fingerprint',
      type: 'expense',
      amountPaise: 12550,
      localDate: '2026-10-12',
      localTime: null,
      merchant: 'Coffee House',
      paymentMethod: 'upi',
      categoryId,
      accountId,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    });
    await updatePendingTransaction(db, 'merchant-sanitization-pending', {
      type: 'expense',
      amountPaise: 12550,
      localDate: '2026-10-12',
      localTime: null,
      merchant: 'Rs. 500 paid at Example Store',
      paymentMethod: 'upi',
      categoryId,
      accountId,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    });
    expect(
      (await listPendingTransactions(db)).find(
        (item) => item.id === 'merchant-sanitization-pending',
      )?.merchant,
    ).toBeNull();
    await updatePendingTransaction(db, 'merchant-sanitization-pending', {
      type: 'expense',
      amountPaise: 12550,
      localDate: '2026-10-12',
      localTime: null,
      merchant: 'Store XX 1234',
      paymentMethod: 'upi',
      categoryId,
      accountId,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    });
    expect(
      (await listPendingTransactions(db)).find(
        (item) => item.id === 'merchant-sanitization-pending',
      )?.merchant,
    ).toBeNull();

    await expect(
      approvePendingTransaction(db, 'merchant-sanitization-pending', {
        type: 'expense',
        amountPaise: 12550,
        localDate: '2026-10-12',
        localTime: null,
        merchant: 'ABCD.EFGHIJ1',
        paymentMethod: 'upi',
        categoryId,
        accountId,
        counterpartyAccountId: null,
        linkedTransactionId: null,
      }),
    ).resolves.toBe('approved');
    expect((await listTransactions(db))[0].merchant).toBeNull();

    const created = await autoAddSmsTransaction(db, 'merchant-sanitization-auto-add', {
      type: 'expense',
      amountPaise: 12551,
      localDate: '2026-10-13',
      localTime: null,
      merchant: 'merchant.12345678.pending',
      paymentMethod: 'upi',
      categoryId,
      accountId,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    });
    expect(created?.merchant).toBeNull();

    await createPendingTransaction(db, {
      id: 'merchant-digit-name',
      source: 'email',
      fingerprint: 'merchant-digit-name-fingerprint',
      type: 'expense',
      amountPaise: 12552,
      localDate: '2026-10-14',
      localTime: null,
      merchant: 'shop.example9 pty',
      paymentMethod: 'upi',
      categoryId,
      accountId,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    });
    expect(
      (await listPendingTransactions(db)).find((item) => item.id === 'merchant-digit-name')
        ?.merchant,
    ).toBe('shop.example9 pty');

    await createPendingTransaction(db, {
      id: 'merchant-raw-reference',
      source: 'email',
      fingerprint: 'merchant-raw-reference-fingerprint',
      type: 'expense',
      amountPaise: 12553,
      localDate: '2026-10-15',
      localTime: null,
      merchant: 'RAW-REFERENCE-123456',
      paymentMethod: 'upi',
      categoryId,
      accountId,
      counterpartyAccountId: null,
      linkedTransactionId: null,
      referenceId: 'RAW-REFERENCE-123456',
    });
    expect(
      (await listPendingTransactions(db)).find((item) => item.id === 'merchant-raw-reference')
        ?.merchant,
    ).toBeNull();
  });

  it('rejects reference-bearing pending records when native fingerprinting fails', async () => {
    const accounts = await listAccounts(db);
    const accountId = accounts.find((item) => item.type === 'bank')?.id ?? accounts[0].id;

    await expect(
      createPendingTransaction(db, {
        id: 'email-missing-reference-hmac',
        source: 'email',
        fingerprint: 'email-missing-reference-hmac-fingerprint',
        type: 'expense',
        amountPaise: 12550,
        localDate: '2026-10-12',
        localTime: '12:30:00',
        merchant: 'Synthetic Store',
        paymentMethod: 'upi',
        categoryId: null,
        accountId,
        counterpartyAccountId: null,
        linkedTransactionId: null,
        referenceId: 'UNFINGERPRINTABLE',
      }),
    ).rejects.toThrow('Secure reference fingerprinting did not return a fingerprint');

    expect(await listPendingTransactions(db)).toHaveLength(0);
  });

  it('requires methods only for supported email types and preserves null on transfers', async () => {
    const accounts = await listAccounts(db);
    const categories = await listCategories(db);
    const accountId = accounts.find((item) => item.type === 'bank')?.id;
    if (!accountId) throw new Error('Expected the seeded bank account');
    const cardAccountId = accounts.find((item) => item.type === 'credit_card')?.id;
    if (!cardAccountId) throw new Error('Expected the test credit card');
    const expenseCategoryId = categories.find(
      (item) => item.kind === 'expense' && !item.isArchived,
    )?.id;
    const incomeCategoryId = categories.find(
      (item) => item.kind === 'income' && !item.isArchived,
    )?.id;
    if (!expenseCategoryId || !incomeCategoryId) {
      throw new Error('Expected seeded income and expense categories');
    }
    await createPendingTransaction(db, {
      id: 'email-approval-requirements',
      source: 'email',
      fingerprint: 'email-approval-requirements-fingerprint',
      type: 'expense',
      amountPaise: 12550,
      localDate: '2024-10-12',
      localTime: null,
      merchant: 'Synthetic Store',
      paymentMethod: null,
      categoryId: null,
      accountId,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    });

    await expect(
      approvePendingTransaction(db, 'email-approval-requirements', {
        type: 'expense',
        amountPaise: 12550,
        localDate: '2024-10-12',
        localTime: null,
        merchant: 'Synthetic Store',
        paymentMethod: null,
        categoryId: expenseCategoryId,
        accountId,
        counterpartyAccountId: null,
        linkedTransactionId: null,
      }),
    ).rejects.toThrow('Select a payment method for this transaction');

    await expect(
      approvePendingTransaction(db, 'email-approval-requirements', {
        type: 'expense',
        amountPaise: 12550,
        localDate: '2024-10-12',
        localTime: null,
        merchant: 'Synthetic Store',
        paymentMethod: 'upi',
        categoryId: expenseCategoryId,
        accountId: null,
        counterpartyAccountId: null,
        linkedTransactionId: null,
      }),
    ).rejects.toThrow('Choose an active account before approving this email transaction');

    await expect(
      approvePendingTransaction(db, 'email-approval-requirements', {
        type: 'expense',
        amountPaise: 12550,
        localDate: '2024-10-12',
        localTime: null,
        merchant: 'Synthetic Store',
        paymentMethod: 'cash',
        categoryId: expenseCategoryId,
        accountId,
        counterpartyAccountId: null,
        linkedTransactionId: null,
      }),
    ).rejects.toThrow(
      'Choose a payment method compatible with the selected account and transaction type',
    );

    await createPendingTransaction(db, {
      id: 'email-valid-expense',
      source: 'email',
      fingerprint: 'email-valid-expense-fingerprint',
      type: 'expense',
      amountPaise: 12556,
      localDate: '2024-10-14',
      localTime: null,
      merchant: 'Synthetic Store',
      paymentMethod: 'upi',
      categoryId: expenseCategoryId,
      accountId,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    });
    await expect(
      approvePendingTransaction(db, 'email-valid-expense', {
        type: 'expense',
        amountPaise: 12556,
        localDate: '2024-10-14',
        localTime: null,
        merchant: 'Synthetic Store',
        paymentMethod: 'upi',
        categoryId: expenseCategoryId,
        accountId,
        counterpartyAccountId: null,
        linkedTransactionId: null,
      }),
    ).resolves.toBe('approved');

    await createPendingTransaction(db, {
      id: 'email-valid-income',
      source: 'email',
      fingerprint: 'email-valid-income-fingerprint',
      type: 'income',
      amountPaise: 12557,
      localDate: '2024-10-15',
      localTime: null,
      merchant: 'Synthetic Store',
      paymentMethod: 'upi',
      categoryId: incomeCategoryId,
      accountId,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    });
    await expect(
      approvePendingTransaction(db, 'email-valid-income', {
        type: 'income',
        amountPaise: 12557,
        localDate: '2024-10-15',
        localTime: null,
        merchant: 'Synthetic Store',
        paymentMethod: 'upi',
        categoryId: incomeCategoryId,
        accountId,
        counterpartyAccountId: null,
        linkedTransactionId: null,
      }),
    ).resolves.toBe('approved');

    const destination = await createAccount(db, {
      name: 'Email transfer destination',
      type: 'bank',
      openingBalancePaise: 0,
    });
    await expect(
      approvePendingTransaction(db, 'email-approval-requirements', {
        type: 'transfer',
        amountPaise: 12550,
        localDate: '2024-10-12',
        localTime: null,
        merchant: 'Synthetic Store',
        paymentMethod: null,
        categoryId: null,
        accountId,
        counterpartyAccountId: destination.id,
        linkedTransactionId: null,
      }),
    ).resolves.toBe('approved');
    expect(
      (await listTransactions(db)).some(
        (transaction) => transaction.type === 'transfer' && transaction.paymentMethod === null,
      ),
    ).toBe(true);

    await createPendingTransaction(db, {
      id: 'email-card-payment',
      source: 'email',
      fingerprint: 'email-card-payment-fingerprint',
      type: 'credit_card_payment',
      amountPaise: 12550,
      localDate: '2024-10-13',
      localTime: null,
      merchant: 'Synthetic Store',
      paymentMethod: null,
      categoryId: null,
      accountId,
      counterpartyAccountId: cardAccountId,
      linkedTransactionId: null,
    });
    await expect(
      approvePendingTransaction(db, 'email-card-payment', {
        type: 'credit_card_payment',
        amountPaise: 12550,
        localDate: '2024-10-13',
        localTime: null,
        merchant: 'Synthetic Store',
        paymentMethod: null,
        categoryId: null,
        accountId,
        counterpartyAccountId: cardAccountId,
        linkedTransactionId: null,
      }),
    ).resolves.toBe('approved');
    expect(
      (await listTransactions(db)).some(
        (transaction) =>
          transaction.type === 'credit_card_payment' && transaction.paymentMethod === null,
      ),
    ).toBe(true);
  });

  it('matches new reference HMACs against dismissed pending transactions', async () => {
    const accounts = await listAccounts(db);
    const accountId = accounts.find((item) => item.type === 'bank')?.id ?? accounts[0].id;
    const referenceHmac = 'c'.repeat(64);
    await insertPendingSmsFixture(
      db,
      candidate({
        fingerprint: 'dismissed-sms-reference',
        referenceHmac,
        accountId,
      }),
    );
    await db.run("UPDATE pending_transactions SET status = 'dismissed' WHERE id = ?", [
      'pending-dismissed-sms-reference',
    ]);

    await expect(
      createPendingTransaction(db, {
        id: 'email-legacy-reference',
        source: 'email',
        fingerprint: 'email-legacy-reference-fingerprint',
        referenceId: 'LEGACY-REFERENCE',
        type: 'expense',
        amountPaise: 12550,
        localDate: '2026-10-12',
        localTime: '12:30:00',
        merchant: 'Synthetic Store',
        paymentMethod: 'upi',
        categoryId: null,
        accountId,
        counterpartyAccountId: null,
        linkedTransactionId: null,
      }),
    ).resolves.toMatchObject({ outcome: 'duplicate', id: 'pending-dismissed-sms-reference' });
  });

  it('keeps same-account fallback matches reviewable instead of discarding them', async () => {
    const accountId = (await listAccounts(db)).find((item) => item.type === 'bank')?.id;
    if (!accountId) throw new Error('Expected the seeded bank account');
    const shared = {
      source: 'email' as const,
      type: 'expense' as const,
      amountPaise: 12550,
      localDate: '2026-10-12',
      localTime: null,
      merchant: 'Synthetic Store',
      paymentMethod: 'upi' as const,
      categoryId: null,
      accountId,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    };

    await createPendingTransaction(db, {
      ...shared,
      id: 'first-email',
      fingerprint: 'first-email-fingerprint',
    });
    await expect(
      createPendingTransaction(db, {
        ...shared,
        id: 'second-email',
        fingerprint: 'second-email-fingerprint',
        merchant: 'Another Store',
        localTime: '18:00:00',
      }),
    ).resolves.toMatchObject({ outcome: 'possible_duplicate', matchingId: 'first-email' });
    expect(await listPendingTransactions(db)).toHaveLength(2);
    const approvalCategory = (await listCategories(db)).find((item) => item.kind === 'expense')!;
    const approvalInput = {
      type: shared.type,
      amountPaise: shared.amountPaise,
      localDate: shared.localDate,
      localTime: shared.localTime,
      merchant: shared.merchant,
      paymentMethod: shared.paymentMethod,
      categoryId: shared.categoryId ?? approvalCategory.id,
      accountId: shared.accountId,
      counterpartyAccountId: shared.counterpartyAccountId,
      linkedTransactionId: shared.linkedTransactionId,
    };
    await expect(approvePendingTransaction(db, 'second-email', approvalInput)).resolves.toBe(
      'possible_duplicate',
    );
    expect(await listTransactions(db)).toHaveLength(0);
    await expect(approvePendingTransaction(db, 'second-email', approvalInput, true)).resolves.toBe(
      'approved',
    );
    expect(await listTransactions(db)).toHaveLength(1);
  });

  it('commits successful exclusive transactions and rolls back failed transaction bodies', async () => {
    const scopedDb = await createSqlJsClient();
    await scopedDb.exec('CREATE TABLE lifecycle_test (value TEXT NOT NULL)');

    await scopedDb.withExclusiveTransaction(async (transactionDb) => {
      await transactionDb.run('INSERT INTO lifecycle_test(value) VALUES (?)', ['committed']);
    });
    await expect(
      scopedDb.withExclusiveTransaction(async (transactionDb) => {
        await transactionDb.run('INSERT INTO lifecycle_test(value) VALUES (?)', ['rolled back']);
        throw new Error('injected operation failure');
      }),
    ).rejects.toThrow('injected operation failure');

    expect(await scopedDb.all<{ value: string }>('SELECT value FROM lifecycle_test')).toEqual([
      { value: 'committed' },
    ]);
  });

  it('stores transfer and card-payment suggestions and preserves SMS date/time on acceptance', async () => {
    await setSmsDetectionEnabled(db, true);
    const accounts = await listAccounts(db);
    const source = accounts.find((item) => item.type === 'bank')!;
    const destination = accounts.find((item) => item.type === 'cash')!;
    const card = accounts.find((item) => item.type === 'credit_card')!;

    await insertPendingSmsFixture(
      db,
      candidate({
        fingerprint: 'transfer-message',
        type: 'transfer',
        paymentMethod: null,
        localDate: '2026-09-29',
        localTime: '09:30:12',
      }),
    );
    let [pending] = await listPendingTransactions(db);
    expect(pending).toMatchObject({
      type: 'transfer',
      localDate: '2026-09-29',
      localTime: '09:30:12',
    });
    await approvePendingTransaction(db, pending.id, {
      type: 'transfer',
      amountPaise: pending.amountPaise,
      localDate: pending.localDate,
      localTime: pending.localTime,
      merchant: pending.merchant,
      paymentMethod: null,
      categoryId: null,
      accountId: source.id,
      counterpartyAccountId: destination.id,
      linkedTransactionId: null,
    });

    await insertPendingSmsFixture(
      db,
      candidate({
        fingerprint: 'card-payment-message',
        type: 'credit_card_payment',
        paymentMethod: null,
      }),
    );
    [pending] = (await listPendingTransactions(db)).filter(
      (item) => item.type === 'credit_card_payment',
    );
    await approvePendingTransaction(db, pending.id, {
      type: 'credit_card_payment',
      amountPaise: pending.amountPaise,
      localDate: pending.localDate,
      localTime: pending.localTime,
      merchant: pending.merchant,
      paymentMethod: null,
      categoryId: null,
      accountId: source.id,
      counterpartyAccountId: card.id,
      linkedTransactionId: null,
    });

    const transactions = await listTransactions(db);
    expect(transactions).toHaveLength(2);
    expect(transactions.find((item) => item.type === 'transfer')).toMatchObject({
      localDate: '2026-09-29',
      localTime: '09:30:12',
      accountId: source.id,
      counterpartyAccountId: destination.id,
    });
    expect(transactions.find((item) => item.type === 'credit_card_payment')).toMatchObject({
      accountId: source.id,
      counterpartyAccountId: card.id,
    });
  });

  it('scrubs prior dismissed records while preserving cross-source deduplication identity', async () => {
    await setSmsDetectionEnabled(db, true);
    await insertPendingSmsFixture(
      db,
      candidate({ referenceId: 'XXXX6789', maskedAccount: 'XXXX1234' }),
    );
    const [pending] = await listPendingTransactions(db);
    await db.run("UPDATE pending_transactions SET status = 'dismissed' WHERE id = ?", [pending.id]);

    await scrubPendingTransactionData(db);

    expect(
      await db.get<{
        fingerprint: string;
        status: string;
        reference_id: string | null;
        masked_account: string | null;
        reference_hmac: string | null;
        dedupe_key: string | null;
        merchant: string | null;
        amount_paise: number;
      }>('SELECT * FROM pending_transactions WHERE id = ?', [pending.id]),
    ).toMatchObject({
      fingerprint: pending.fingerprint,
      status: 'dismissed',
      reference_id: null,
      masked_account: 'XXXX1234',
      reference_hmac: pending.referenceHmac,
      dedupe_key: pending.dedupeKey,
      amount_paise: pending.amountPaise,
    });
  });

  it('confirms one expense once and never creates transfer/card-bill/loan entries', async () => {
    await setSmsDetectionEnabled(db, true);
    const accounts = await listAccounts(db);
    const categories = await listCategories(db);
    const account = accounts.find((item) => item.type === 'bank')!;
    const category = categories.find((item) => item.kind === 'expense')!;
    const acceptedRefHmac = 'a'.repeat(64);
    await insertPendingSmsFixture(
      db,
      candidate({ fingerprint: 'accepted-sms-fingerprint', referenceHmac: acceptedRefHmac }),
    );
    const [pending] = await listPendingTransactions(db);
    const input = {
      type: 'expense' as const,
      amountPaise: pending.amountPaise,
      localDate: pending.localDate,
      localTime: pending.localTime,
      merchant: pending.merchant,
      paymentMethod: 'upi' as const,
      categoryId: category.id,
      accountId: account.id,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    };

    const confirmations = await Promise.allSettled([
      approvePendingTransaction(db, pending.id, input),
      approvePendingTransaction(db, pending.id, input),
    ]);
    expect(confirmations.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(confirmations.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect(await listPendingTransactions(db)).toHaveLength(0);
    expect(await listTransactions(db)).toHaveLength(1);
    expect(
      await db.get('SELECT status, transaction_id FROM pending_transactions WHERE id = ?', [
        pending.id,
      ]),
    ).toBeUndefined();
    const finalized = await db.get<{
      source_fingerprint: string | null;
      reference_hmac: string | null;
    }>('SELECT source_fingerprint, reference_hmac FROM transactions');
    expect(finalized).toEqual({
      source_fingerprint: 'accepted-sms-fingerprint',
      reference_hmac: acceptedRefHmac,
    });
    expect(
      await db.get<{ transaction_id: string }>(
        `SELECT transaction_id FROM transaction_fingerprints WHERE fingerprint = ? AND kind = 'sms_auto_added'`,
        ['accepted-sms-fingerprint'],
      ),
    ).toEqual({ transaction_id: expect.any(String) });
    expect(await autoAddSmsTransaction(db, 'accepted-sms-fingerprint', input)).toBeNull();

    for (const [index, type] of ['loan_given', 'loan_received', 'loan_repayment'].entries()) {
      await expect(
        db.run(
          `INSERT INTO pending_transactions
            (id, fingerprint, suggested_type, amount_paise, local_date, confidence, status, created_at, updated_at)
           VALUES (?, ?, ?, 100, '2026-10-12', 50, 'pending', 'x', 'x')`,
          [`invalid-${index}`, `fingerprint-${index}`, type],
        ),
      ).rejects.toThrow();
    }
  });

  it('serializes normal transaction writes with SMS acceptance and retains merchant and notes', async () => {
    await setSmsDetectionEnabled(db, true);
    const accounts = await listAccounts(db);
    const categories = await listCategories(db);
    const account = accounts.find((item) => item.type === 'bank')!;
    const category = categories.find((item) => item.kind === 'expense')!;
    await insertPendingSmsFixture(db, candidate({ fingerprint: 'concurrent-sms-write' }));
    const [pending] = await listPendingTransactions(db);
    const normalTransaction = createTransaction(db, {
      type: 'expense',
      amountPaise: parseRupeeInput('10'),
      categoryId: category.id,
      accountId: account.id,
      counterpartyAccountId: null,
      paymentMethod: 'upi',
      localDate: '2026-10-12',
      note: 'Keep this note',
      merchant: 'Normal payee',
    });
    const smsAcceptance = approvePendingTransaction(db, pending.id, {
      type: 'expense',
      amountPaise: pending.amountPaise,
      localDate: pending.localDate,
      localTime: pending.localTime,
      merchant: 'SMS payee',
      paymentMethod: 'upi',
      categoryId: category.id,
      accountId: account.id,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    });
    await Promise.all([normalTransaction, smsAcceptance]);

    let transactions = await listTransactions(db);
    expect(transactions).toHaveLength(2);
    const normal = transactions.find((item) => item.merchant === 'Normal payee')!;
    expect(normal.note).toBe('Keep this note');
    await updateTransaction(db, normal.id, {
      type: 'expense',
      amountPaise: normal.amountPaise,
      categoryId: category.id,
      accountId: account.id,
      counterpartyAccountId: null,
      paymentMethod: 'upi',
      localDate: normal.localDate,
      localTime: normal.localTime,
      note: normal.note,
      merchant: normal.merchant,
    });
    transactions = await listTransactions(db);
    expect(transactions.find((item) => item.id === normal.id)).toMatchObject({
      merchant: 'Normal payee',
      note: 'Keep this note',
    });
    expect(transactions.find((item) => item.merchant === 'SMS payee')).toMatchObject({
      merchant: 'SMS payee',
      note: null,
    });
  });

  it('detects payment methods and maps them to existing active account IDs', async () => {
    expect(detectSmsPaymentMethod('Paid by CREDIT CARD')).toBe('credit_card');
    expect(detectSmsPaymentMethod('Paid using Debit Card')).toBe('debit_card');
    expect(detectSmsPaymentMethod('Paid with UPI')).toBe('upi');
    expect(detectSmsPaymentMethod('Paid via NEFT')).toBe('bank_transfer');
    expect(detectSmsPaymentMethod('Paid through IMPS')).toBe('bank_transfer');
    expect(detectSmsPaymentMethod('Paid through RTGS')).toBe('bank_transfer');
    expect(detectSmsPaymentMethod('Paid by bank transfer')).toBe('bank_transfer');
    expect(detectSmsPaymentMethod('Paid in cash')).toBe('other');

    const accounts = await listAccounts(db);
    const bank = accounts.find((account) => account.type === 'bank' && !account.isArchived)!;
    const card = accounts.find((account) => account.type === 'credit_card' && !account.isArchived)!;
    const defaults = {
      type: 'expense' as const,
      maskedAccount: null,
      defaultAccountId: bank.id,
    };
    for (const paymentMethod of ['debit_card', 'upi', 'bank_transfer', 'other'] as const) {
      expect(suggestSmsAccountId(accounts, { ...defaults, paymentMethod })).toBe(bank.id);
    }
    expect(
      suggestSmsAccountId(accounts, {
        ...defaults,
        paymentMethod: 'credit_card',
      }),
    ).toBe(card.id);
  });

  it('suggests a uniquely matched credit card and leaves ambiguous cards unselected', () => {
    const cards = [
      {
        id: 'card-1',
        name: 'Main Card 1234',
        type: 'credit_card' as const,
        isArchived: false,
      },
      {
        id: 'card-2',
        name: 'Travel Card 5678',
        type: 'credit_card' as const,
        isArchived: false,
      },
    ];
    expect(
      suggestSmsAccountId(cards, {
        type: 'expense',
        paymentMethod: 'credit_card',
        maskedAccount: 'XXXX5678',
        defaultAccountId: null,
      }),
    ).toBe('card-2');
    expect(
      suggestSmsAccountId(cards, {
        type: 'expense',
        paymentMethod: 'credit_card',
        maskedAccount: null,
        defaultAccountId: null,
      }),
    ).toBeNull();
    expect(
      suggestSmsAccountId([cards[0], { ...cards[1], name: 'Second Card 1234' }], {
        type: 'expense',
        paymentMethod: 'credit_card',
        maskedAccount: 'XXXX1234',
        defaultAccountId: null,
      }),
    ).toBeNull();
    expect(
      suggestSmsAccountId([cards[0]], {
        type: 'expense',
        paymentMethod: 'credit_card',
        maskedAccount: null,
        defaultAccountId: null,
      }),
    ).toBe('card-1');
  });

  it('serializes concurrent acceptance of different pending items without losing either', async () => {
    await setSmsDetectionEnabled(db, true);
    const accounts = await listAccounts(db);
    const categories = await listCategories(db);
    const account = accounts.find((item) => item.type === 'bank')!;
    const category = categories.find((item) => item.kind === 'expense')!;
    await insertPendingSmsFixture(db, candidate({ fingerprint: 'contention-first' }));
    await insertPendingSmsFixture(
      db,
      candidate({ fingerprint: 'contention-second', amountPaise: 13550 }),
    );
    const pending = await listPendingTransactions(db);
    const accept = (item: (typeof pending)[number]) =>
      approvePendingTransaction(db, item.id, {
        type: 'expense',
        amountPaise: item.amountPaise,
        localDate: item.localDate,
        localTime: item.localTime,
        merchant: item.merchant,
        paymentMethod: 'upi',
        categoryId: category.id,
        accountId: account.id,
        counterpartyAccountId: null,
        linkedTransactionId: null,
      });

    await expect(Promise.all(pending.map(accept))).resolves.toHaveLength(2);
    expect(await listPendingTransactions(db)).toHaveLength(0);
    expect(await listTransactions(db)).toHaveLength(2);
  });

  it('retries a transient SQLite lock around the whole atomic acceptance only once', async () => {
    await setSmsDetectionEnabled(db, true);
    const account = (await listAccounts(db)).find((item) => item.type === 'bank')!;
    const category = (await listCategories(db)).find((item) => item.kind === 'expense')!;
    await insertPendingSmsFixture(db, candidate({ fingerprint: 'transient-lock' }));
    const [pending] = await listPendingTransactions(db);
    const withExclusiveTransaction = db.withExclusiveTransaction.bind(db);
    let attempts = 0;
    db.withExclusiveTransaction = async (operation) => {
      attempts += 1;
      if (attempts === 1)
        throw Object.assign(new Error('database is locked'), {
          code: 'ERR_SQLITE_ERROR',
        });
      return withExclusiveTransaction(operation);
    };

    await approvePendingTransaction(db, pending.id, {
      type: 'expense',
      amountPaise: pending.amountPaise,
      localDate: pending.localDate,
      localTime: pending.localTime,
      merchant: pending.merchant,
      paymentMethod: 'upi',
      categoryId: category.id,
      accountId: account.id,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    });

    db.withExclusiveTransaction = withExclusiveTransaction;
    expect(attempts).toBe(2);
    expect(await listTransactions(db)).toHaveLength(1);
    expect(await listPendingTransactions(db)).toHaveLength(0);
    expect(
      await db.get<{ transaction_id: string }>(
        `SELECT transaction_id FROM transaction_fingerprints WHERE fingerprint = ? AND kind = 'sms_auto_added'`,
        [pending.fingerprint],
      ),
    ).toEqual({ transaction_id: expect.any(String) });
  });

  it('confirms credit-card purchases as one expense in the existing ledger', async () => {
    await setSmsDetectionEnabled(db, true);
    const accounts = await listAccounts(db);
    const categories = await listCategories(db);
    const card = accounts.find((item) => item.type === 'credit_card')!;
    const category = categories.find((item) => item.kind === 'expense')!;
    await insertPendingSmsFixture(db, candidate({ paymentMethod: 'credit_card' }));
    const [pending] = await listPendingTransactions(db);
    await approvePendingTransaction(db, pending.id, {
      type: 'expense',
      amountPaise: pending.amountPaise,
      localDate: pending.localDate,
      localTime: pending.localTime,
      merchant: pending.merchant,
      paymentMethod: 'credit_card',
      categoryId: category.id,
      accountId: card.id,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    });
    const transactions = await listTransactions(db);
    expect(transactions).toHaveLength(1);
    expect(transactions[0]).toMatchObject({
      type: 'expense',
      accountId: card.id,
      paymentMethod: 'credit_card',
    });
    expect(incomeExpenseTotals(transactions).expensePaise).toBe(candidate().amountPaise);
  });

  it('records a refund against its original expense using existing refund rules', async () => {
    await setSmsDetectionEnabled(db, true);
    const accounts = await listAccounts(db);
    const categories = await listCategories(db);
    const account = accounts.find((item) => item.type === 'bank')!;
    const category = categories.find((item) => item.kind === 'expense')!;
    const original = await createTransaction(db, {
      type: 'expense',
      amountPaise: parseRupeeInput('100'),
      categoryId: category.id,
      accountId: account.id,
      counterpartyAccountId: null,
      paymentMethod: 'upi',
      localDate: '2026-10-10',
      note: null,
      merchant: 'Store',
    });
    await insertPendingSmsFixture(
      db,
      candidate({
        fingerprint: 'synthetic-refund-fingerprint',
        type: 'refund',
        amountPaise: parseRupeeInput('25'),
        localDate: '2026-10-12',
      }),
    );
    const [pending] = await listPendingTransactions(db);
    await approvePendingTransaction(db, pending.id, {
      type: 'refund',
      amountPaise: pending.amountPaise,
      localDate: pending.localDate,
      localTime: pending.localTime,
      merchant: 'Store',
      paymentMethod: 'upi',
      categoryId: null,
      accountId: account.id,
      counterpartyAccountId: null,
      linkedTransactionId: original.id,
    });

    const transactions = await listTransactions(db);
    expect(transactions.map((transaction) => transaction.type)).toEqual(['refund', 'expense']);
    expect(incomeExpenseTotals(transactions).expensePaise).toBe(parseRupeeInput('75'));
  });

  it('allows editing and deleting candidates without touching the ledger', async () => {
    await setSmsDetectionEnabled(db, true);
    await insertPendingSmsFixture(db, candidate());
    const [pending] = await listPendingTransactions(db);
    await updatePendingTransaction(db, pending.id, {
      type: 'income',
      amountPaise: parseRupeeInput('75'),
      localDate: '2026-10-13',
      localTime: '15:42:00',
      merchant: 'Edited source',
      paymentMethod: 'bank_transfer',
      categoryId: null,
      accountId: null,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    });
    expect(await listPendingTransactions(db)).toMatchObject([
      {
        type: 'income',
        amountPaise: parseRupeeInput('75'),
        merchant: 'Edited source',
      },
    ]);
    await rejectPendingTransaction(db, pending.id);
    expect(await listPendingTransactions(db)).toHaveLength(0);
    expect(await listTransactions(db)).toHaveLength(0);
    expect(
      await db.get<{
        status: string;
        fingerprint: string;
        reference_id: string | null;
        masked_account: string | null;
        merchant: string | null;
        amount_paise: number;
        local_date: string;
      }>('SELECT * FROM pending_transactions WHERE id = ?', [pending.id]),
    ).toMatchObject({
      status: 'dismissed',
      fingerprint: pending.fingerprint,
      reference_id: null,
      masked_account: null,
      merchant: 'Edited source',
      amount_paise: 7500,
      local_date: '2026-10-13',
    });
  });

  it('accepts an unchanged display date and preserves SMS date and time', async () => {
    await setSmsDetectionEnabled(db, true);
    await insertPendingSmsFixture(
      db,
      candidate({ localDate: '2026-09-29', localTime: '09:17:42' }),
    );
    const [pending] = await listPendingTransactions(db);
    const unchangedDate = parseDateInput(formatDisplayDate(pending.localDate));
    await updatePendingTransaction(db, pending.id, {
      type: pending.type,
      amountPaise: pending.amountPaise,
      localDate: unchangedDate,
      localTime: pending.localTime,
      merchant: pending.merchant,
      paymentMethod: pending.paymentMethod,
      categoryId: null,
      accountId: null,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    });

    const [edited] = await listPendingTransactions(db);
    expect(edited).toMatchObject({
      localDate: '2026-09-29',
      localTime: '09:17:42',
    });
  });

  it('keeps stale review actions from changing pending rows', async () => {
    await expect(
      updatePendingTransaction(db, 'missing-review-id', {
        type: 'expense',
        amountPaise: 100,
        localDate: '2026-10-12',
        localTime: null,
        merchant: null,
        paymentMethod: 'cash',
        categoryId: null,
        accountId: null,
        counterpartyAccountId: null,
        linkedTransactionId: null,
      }),
    ).rejects.toThrow('no longer available');
    await expect(rejectPendingTransaction(db, 'missing-review-id')).rejects.toThrow(
      'no longer available',
    );
  });

  it('rolls back acceptance and retains the review item when a database write fails', async () => {
    await setSmsDetectionEnabled(db, true);
    const accounts = await listAccounts(db);
    const categories = await listCategories(db);
    const account = accounts.find((item) => item.type === 'bank')!;
    const category = categories.find((item) => item.kind === 'expense')!;
    await insertPendingSmsFixture(db, candidate());
    const [pending] = await listPendingTransactions(db);
    const input = {
      type: 'expense' as const,
      amountPaise: pending.amountPaise,
      localDate: pending.localDate,
      localTime: pending.localTime,
      merchant: pending.merchant,
      paymentMethod: 'upi' as const,
      categoryId: category.id,
      accountId: account.id,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    };
    const failure = new Error('injected final SMS delete failure');
    const failingClient = (client: DbClient): DbClient => ({
      exec: (sql) => client.exec(sql),
      run: async (sql, params) => {
        if (sql.includes('DELETE FROM pending_transactions')) {
          throw failure;
        }
        await client.run(sql, params);
      },
      get: (sql, params) => client.get(sql, params),
      all: (sql, params) => client.all(sql, params),
      withTransaction: (operation) =>
        client.withTransaction((transactionDb) => operation(failingClient(transactionDb))),
      withExclusiveTransaction: (operation) =>
        client.withExclusiveTransaction((transactionDb) => operation(failingClient(transactionDb))),
    });
    await expect(approvePendingTransaction(failingClient(db), pending.id, input)).rejects.toThrow(
      'injected final SMS delete failure',
    );
    expect(await listPendingTransactions(db)).toHaveLength(1);
    expect(await listTransactions(db)).toHaveLength(0);
    expect(
      await db.get(
        `SELECT transaction_id FROM transaction_fingerprints WHERE fingerprint = ? AND kind = 'sms_auto_added'`,
        [pending.fingerprint],
      ),
    ).toBeUndefined();
    expect(await db.get<{ integrity_check: string }>('PRAGMA integrity_check')).toEqual({
      integrity_check: 'ok',
    });
  });

  it('rejects future income or expense acceptance without losing the review item', async () => {
    await setSmsDetectionEnabled(db, true);
    const accounts = await listAccounts(db);
    const categories = await listCategories(db);
    const account = accounts.find((item) => item.type === 'bank')!;
    const category = categories.find((item) => item.kind === 'income')!;
    await insertPendingSmsFixture(
      db,
      candidate({
        fingerprint: 'future-sms',
        type: 'income',
        localDate: '2099-01-01',
        paymentMethod: 'bank_transfer',
      }),
    );
    const [pending] = await listPendingTransactions(db);
    await expect(
      approvePendingTransaction(db, pending.id, {
        type: 'income',
        amountPaise: pending.amountPaise,
        localDate: pending.localDate,
        localTime: pending.localTime,
        merchant: pending.merchant,
        paymentMethod: 'bank_transfer',
        categoryId: category.id,
        accountId: account.id,
        counterpartyAccountId: null,
        linkedTransactionId: null,
      }),
    ).rejects.toThrow('cannot be dated in the future');
    expect(await listPendingTransactions(db)).toHaveLength(1);
    expect(await listTransactions(db)).toHaveLength(0);
  });

  it('keeps detection opt-in local and preserves accepted transactions across merge restore', async () => {
    const backup = await createBackup(db);
    expect(backup.data.app_settings.map((setting) => setting.key)).not.toContain(
      'sms_detection_enabled',
    );

    await setSmsDetectionEnabled(db, true);
    const accounts = await listAccounts(db);
    const categories = await listCategories(db);
    const account = accounts.find((item) => item.type === 'bank')!;
    const category = categories.find((item) => item.kind === 'expense')!;
    await insertPendingSmsFixture(db, candidate());
    const [pending] = await listPendingTransactions(db);
    await approvePendingTransaction(db, pending.id, {
      type: 'expense',
      amountPaise: pending.amountPaise,
      localDate: pending.localDate,
      localTime: pending.localTime,
      merchant: pending.merchant,
      paymentMethod: 'upi',
      categoryId: category.id,
      accountId: account.id,
      counterpartyAccountId: null,
      linkedTransactionId: null,
    });

    await expect(restoreBackup(db, backup)).resolves.toBeUndefined();
    const persistedSmsRows = await db.all<{ id: string; status: string }>(
      'SELECT id, status FROM pending_transactions',
    );
    expect(persistedSmsRows).toEqual([]);
    expect(await listTransactions(db)).toHaveLength(1);
    expect((await getAppSettings(db)).smsDetectionEnabled).toBe(true);
  });

  it('preserves pending SMS and transaction datetime fields when migrations are rerun', async () => {
    const accounts = await listAccounts(db);
    const categories = await listCategories(db);
    const account = accounts.find((item) => item.type === 'bank')!;
    const category = categories.find((item) => item.kind === 'expense')!;
    await setSmsDetectionEnabled(db, true);
    await insertPendingSmsFixture(db, candidate());
    const [pending] = await listPendingTransactions(db);
    await createTransaction(db, {
      type: 'expense',
      amountPaise: parseRupeeInput('25'),
      categoryId: category.id,
      accountId: account.id,
      counterpartyAccountId: null,
      paymentMethod: 'upi',
      localDate: '2026-09-29',
      localTime: '18:42:17',
      note: null,
      merchant: 'Store',
    });

    await migrate(db);

    expect(
      await db.get<{
        local_time: string | null;
        transaction_datetime: string | null;
        counterparty_account_id: string | null;
      }>(
        `SELECT local_time, transaction_datetime, counterparty_account_id
         FROM pending_transactions WHERE id = ?`,
        [pending.id],
      ),
    ).toEqual({
      local_time: '12:30:00',
      transaction_datetime: '2026-10-12T12:30:00',
      counterparty_account_id: null,
    });
    expect(
      await db.get<{ local_time: string | null; transaction_datetime: string | null }>(
        'SELECT local_time, transaction_datetime FROM transactions WHERE merchant = ?',
        ['Store'],
      ),
    ).toEqual({
      local_time: '18:42:17',
      transaction_datetime: '2026-09-29T18:42:17',
    });
  });

  it('preserves transaction times through backup and restore', async () => {
    const accounts = await listAccounts(db);
    const categories = await listCategories(db);
    const account = accounts.find((item) => item.type === 'bank')!;
    const category = categories.find((item) => item.kind === 'expense')!;
    await createTransaction(db, {
      type: 'expense',
      amountPaise: parseRupeeInput('25'),
      categoryId: category.id,
      accountId: account.id,
      counterpartyAccountId: null,
      paymentMethod: 'upi',
      localDate: '2026-09-29',
      localTime: '18:42:17',
      note: null,
      merchant: 'Store',
    });
    const backup = await createBackup(db);
    await restoreBackup(db, backup);

    expect(await listTransactions(db)).toMatchObject([
      { localDate: '2026-09-29', localTime: '18:42:17' },
    ]);
  });
});

type PendingSmsFixture = {
  fingerprint: string;
  referenceHmac?: string | null;
  referenceId: string | null;
  maskedAccount: string | null;
  type: 'income' | 'expense' | 'refund' | 'transfer' | 'credit_card_payment';
  amountPaise: number;
  localDate: string;
  localTime: string | null;
  merchant: string | null;
  paymentMethod: 'cash' | 'upi' | 'debit_card' | 'credit_card' | 'bank_transfer' | 'other' | null;
  confidence: number;
  categoryId?: string | null;
  accountId?: string | null;
  counterpartyAccountId?: string | null;
};

async function insertPendingSmsFixture(db: DbClient, fixture: PendingSmsFixture): Promise<void> {
  const referenceId = fixture.referenceId ? `XXXX${fixture.referenceId.slice(-4)}` : null;
  const transactionDatetime = fixture.localTime
    ? `${fixture.localDate}T${fixture.localTime.length === 5 ? `${fixture.localTime}:00` : fixture.localTime}`
    : null;
  await db.run(
    `INSERT INTO pending_transactions (
      id, fingerprint, reference_id, masked_account, suggested_type, amount_paise,
      local_date, local_time, transaction_datetime, merchant, payment_method, confidence,
      category_id, account_id, counterparty_account_id, reference_hmac,
      status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    [
      `pending-${fixture.fingerprint}`,
      fixture.fingerprint,
      referenceId,
      fixture.maskedAccount,
      fixture.type,
      fixture.amountPaise,
      fixture.localDate,
      fixture.localTime,
      transactionDatetime,
      fixture.merchant,
      fixture.paymentMethod,
      fixture.confidence,
      fixture.categoryId ?? null,
      fixture.accountId ?? null,
      fixture.counterpartyAccountId ?? null,
      fixture.referenceHmac ?? null,
      '2026-10-12T12:30:00.000Z',
      '2026-10-12T12:30:00.000Z',
    ],
  );
}

function candidate(overrides: Partial<PendingSmsFixture> = {}): PendingSmsFixture {
  return {
    fingerprint: 'synthetic-bank-sms-fingerprint',
    referenceId: null,
    maskedAccount: null,
    type: 'expense',
    amountPaise: parseRupeeInput('125.50'),
    localDate: '2026-10-12',
    localTime: '12:30:00',
    merchant: 'Synthetic Store',
    paymentMethod: 'upi',
    confidence: 92,
    ...overrides,
  };
}
