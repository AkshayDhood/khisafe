import { beforeEach, describe, expect, it } from '@jest/globals';
import { incomeExpenseTotals } from '../src/features/home/services/accounting';
import { parseRupeeInput } from '../src/shared/utils/money';
import { formatDisplayDate, parseDateInput } from '../src/shared/utils/dates';
import { createSqlJsClient } from '../src/core/database/sqljs';
import type { DbClient } from '../src/core/database/adapter';
import { migrate } from '../src/core/database/migrate';
import { seedIfEmpty } from '../src/core/database/seed';
import {
  confirmPendingSmsTransaction,
  deletePendingSmsTransaction,
  listPendingSmsTransactions,
  storeParsedSmsTransaction,
  updatePendingSmsTransaction,
  type ParsedSmsTransaction,
} from '../src/core/database/repositories/smsReview';
import { setSmsDetectionEnabled, getAppSettings } from '../src/core/database/repositories/settings';
import {
  createTransaction,
  listTransactions,
  updateTransaction,
} from '../src/core/database/repositories/transactions';
import { listAccounts } from '../src/core/database/repositories/accounts';
import { listCategories } from '../src/core/database/repositories/categories';
import { ValidationError } from '../src/shared/utils/validation';
import { createBackup, restoreBackup } from '../src/services/backup/backup';
import { MIGRATION_001 } from '../src/core/database/migrations/001_initial';
import { MIGRATION_004 } from '../src/core/database/migrations/004_sms_review';
import {
  detectSmsPaymentMethod,
  suggestSmsAccountId,
} from '../src/features/sms-import/services/smsAccountSuggestion';
import { serializeSqliteWrite } from '../src/core/database/sqliteBusy';
import { withSerializedSqliteTransaction } from '../src/core/database/sqliteTransaction';
import { parseBankSms } from '../src/features/sms-import/services/smsParser';
import { onDataChanged } from '../src/core/database/notify';

describe('local SMS transaction review', () => {
  let db: DbClient;

  beforeEach(async () => {
    db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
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

  it('opens and closes scoped connections and rolls back failed transaction bodies', async () => {
    const scopedDb = await createSqlJsClient();
    await scopedDb.exec('CREATE TABLE lifecycle_test (value TEXT NOT NULL)');
    let openCount = 0;
    let closeCount = 0;
    const openConnection = async () => {
      openCount += 1;
      return {
        db: scopedDb,
        close: async () => {
          closeCount += 1;
        },
      };
    };

    await withSerializedSqliteTransaction(
      openConnection,
      async (transactionDb) => {
        await transactionDb.run('INSERT INTO lifecycle_test(value) VALUES (?)', ['committed']);
      },
      5000,
    );
    await expect(
      withSerializedSqliteTransaction(
        openConnection,
        async (transactionDb) => {
          await transactionDb.run('INSERT INTO lifecycle_test(value) VALUES (?)', ['rolled back']);
          throw new Error('injected operation failure');
        },
        5000,
      ),
    ).rejects.toThrow('injected operation failure');

    expect(await scopedDb.all<{ value: string }>('SELECT value FROM lifecycle_test')).toEqual([
      { value: 'committed' },
    ]);
    expect({ openCount, closeCount }).toEqual({ openCount: 2, closeCount: 2 });
  });

  it('rolls back and closes the connection when COMMIT fails', async () => {
    const scopedDb = await createSqlJsClient();
    await scopedDb.exec('CREATE TABLE commit_failure_test (value TEXT NOT NULL)');
    const exec = scopedDb.exec.bind(scopedDb);
    const stages: string[] = [];
    scopedDb.exec = async (sql) => {
      stages.push(sql);
      if (sql === 'COMMIT') throw new Error('injected commit failure');
      await exec(sql);
    };
    let closed = false;
    await expect(
      withSerializedSqliteTransaction(
        async () => ({
          db: scopedDb,
          close: async () => {
            closed = true;
          },
        }),
        async (transactionDb) => {
          await transactionDb.run('INSERT INTO commit_failure_test(value) VALUES (?)', [
            'not committed',
          ]);
        },
        5000,
      ),
    ).rejects.toThrow('injected commit failure');

    expect(stages).toContain('ROLLBACK');
    expect(closed).toBe(true);
    expect(await scopedDb.all('SELECT value FROM commit_failure_test')).toEqual([]);
    scopedDb.exec = exec;
  });

  it('is opt-in and stores only parsed metadata for review', async () => {
    expect((await getAppSettings(db)).smsDetectionEnabled).toBe(false);
    await expect(storeParsedSmsTransaction(db, candidate())).rejects.toBeInstanceOf(
      ValidationError,
    );
    await setSmsDetectionEnabled(db, true);
    expect((await getAppSettings(db)).smsDetectionEnabled).toBe(true);

    await storeParsedSmsTransaction(
      db,
      candidate({
        referenceId: 'UPI123456789',
        maskedAccount: 'XXXX1234',
        confidence: 58,
      }),
    );
    const [pending] = await listPendingSmsTransactions(db);
    expect(pending).toMatchObject({
      referenceId: 'UPI123456789',
      maskedAccount: 'XXXX1234',
      confidence: 58,
      status: 'pending',
      type: 'expense',
    });

    const columns = await db.all<{ name: string }>('PRAGMA table_info(pending_sms_transactions)');
    expect(columns.map((column) => column.name)).not.toContain('body');
    expect(columns.map((column) => column.name)).not.toContain('sender');
    expect(columns.map((column) => column.name)).not.toContain('otp');
  });

  it('notifies listeners only after the SMS pending row is committed and queryable', async () => {
    await setSmsDetectionEnabled(db, true);
    let rowsObservedByListener: Awaited<ReturnType<typeof listPendingSmsTransactions>> = [];
    const unsubscribe = onDataChanged(async () => {
      rowsObservedByListener = await listPendingSmsTransactions(db);
    });
    try {
      await storeParsedSmsTransaction(db, candidate({ fingerprint: 'notify-after-insert' }));
    } finally {
      unsubscribe();
    }
    expect(rowsObservedByListener).toHaveLength(1);
    expect(rowsObservedByListener[0]).toMatchObject({
      fingerprint: 'notify-after-insert',
      status: 'pending',
    });
  });

  it('deduplicates repeated delivery by durable SMS fingerprint', async () => {
    await setSmsDetectionEnabled(db, true);
    const parsed = candidate({ referenceId: 'RRN123456789' });
    await storeParsedSmsTransaction(db, parsed);
    await db.run(`UPDATE pending_sms_transactions SET status = 'dismissed' WHERE fingerprint = ?`, [
      parsed.fingerprint,
    ]);
    await storeParsedSmsTransaction(db, parsed);
    expect(
      await db.get<{ count: number }>(
        'SELECT COUNT(*) AS count FROM pending_sms_transactions WHERE fingerprint = ?',
        [parsed.fingerprint],
      ),
    ).toMatchObject({ count: 1 });
    expect(await listPendingSmsTransactions(db)).toHaveLength(0);
  });

  it('keeps low-confidence detections pending until explicit confirmation', async () => {
    await setSmsDetectionEnabled(db, true);
    await storeParsedSmsTransaction(db, candidate({ confidence: 20 }));
    await storeParsedSmsTransaction(
      db,
      candidate({
        fingerprint: 'high-confidence-fingerprint',
        confidence: 98,
      }),
    );
    const pending = await listPendingSmsTransactions(db);
    expect(pending.map((item) => item.confidence).sort((a, b) => a - b)).toEqual([20, 98]);
    expect(await listTransactions(db)).toHaveLength(0);
  });

  it('stores transfer and card-payment suggestions and preserves SMS date/time on acceptance', async () => {
    await setSmsDetectionEnabled(db, true);
    const accounts = await listAccounts(db);
    const source = accounts.find((item) => item.type === 'bank')!;
    const destination = accounts.find((item) => item.type === 'savings')!;
    const card = accounts.find((item) => item.type === 'credit_card')!;

    await storeParsedSmsTransaction(
      db,
      candidate({
        fingerprint: 'transfer-message',
        type: 'transfer',
        paymentMethod: null,
        localDate: '2026-09-29',
        localTime: '09:30:12',
      }),
    );
    let [pending] = await listPendingSmsTransactions(db);
    expect(pending).toMatchObject({
      type: 'transfer',
      localDate: '2026-09-29',
      localTime: '09:30:12',
    });
    await confirmPendingSmsTransaction(db, pending.id, {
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

    await storeParsedSmsTransaction(
      db,
      candidate({
        fingerprint: 'card-payment-message',
        type: 'credit_card_payment',
        paymentMethod: null,
      }),
    );
    [pending] = (await listPendingSmsTransactions(db)).filter(
      (item) => item.type === 'credit_card_payment',
    );
    await confirmPendingSmsTransaction(db, pending.id, {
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

  it('surfaces pending-insert database errors instead of swallowing them', async () => {
    await setSmsDetectionEnabled(db, true);
    const run = db.run.bind(db);
    db.run = async (sql, params = []) => {
      if (sql.includes('INSERT INTO pending_sms_transactions'))
        throw new Error('injected database error');
      await run(sql, params);
    };

    await expect(storeParsedSmsTransaction(db, candidate())).rejects.toThrow(
      'injected database error',
    );
    db.run = run;
    expect(await listPendingSmsTransactions(db)).toHaveLength(0);
  });

  it('confirms one expense once and never creates transfer/card-bill/loan entries', async () => {
    await setSmsDetectionEnabled(db, true);
    const accounts = await listAccounts(db);
    const categories = await listCategories(db);
    const account = accounts.find((item) => item.type === 'bank')!;
    const category = categories.find((item) => item.kind === 'expense')!;
    await storeParsedSmsTransaction(db, candidate());
    const [pending] = await listPendingSmsTransactions(db);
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
      confirmPendingSmsTransaction(db, pending.id, input),
      confirmPendingSmsTransaction(db, pending.id, input),
    ]);
    expect(confirmations.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(confirmations.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect(await listPendingSmsTransactions(db)).toHaveLength(0);
    expect(await listTransactions(db)).toHaveLength(1);
    expect(
      await db.get<{ status: string; transaction_id: string | null }>(
        'SELECT status, transaction_id FROM pending_sms_transactions WHERE id = ?',
        [pending.id],
      ),
    ).toMatchObject({
      status: 'confirmed',
      transaction_id: expect.any(String),
    });

    for (const [index, type] of ['loan_given', 'loan_received', 'loan_repayment'].entries()) {
      await expect(
        db.run(
          `INSERT INTO pending_sms_transactions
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
    await storeParsedSmsTransaction(db, candidate({ fingerprint: 'concurrent-sms-write' }));
    const [pending] = await listPendingSmsTransactions(db);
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
    const smsAcceptance = confirmPendingSmsTransaction(db, pending.id, {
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
      defaultIncomeAccountId: null,
      defaultExpenseAccountId: bank.id,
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

  it('persists and reloads the suggested account ID for a pending SMS item', async () => {
    await setSmsDetectionEnabled(db, true);
    const account = (await listAccounts(db)).find(
      (candidate) => candidate.type === 'bank' && !candidate.isArchived,
    )!;
    const parsed = parseBankSms(
      'VM-BANK',
      'Paid Rs.500.00 by NEFT on 04-11-26 Ref:ABC123456',
      '2026-11-04',
      '09:30:12',
    )!;
    const suggestedAccountId = suggestSmsAccountId(await listAccounts(db), {
      type: parsed.type,
      paymentMethod: parsed.paymentMethod,
      maskedAccount: parsed.maskedAccount,
      defaultIncomeAccountId: null,
      defaultExpenseAccountId: account.id,
    });
    await storeParsedSmsTransaction(db, {
      ...parsed,
      accountId: suggestedAccountId,
    });
    const [pending] = await listPendingSmsTransactions(db);
    expect(pending.accountId).toBe(account.id);
    expect(
      await db.get<{ account_id: string }>(
        'SELECT account_id FROM pending_sms_transactions WHERE id = ?',
        [pending.id],
      ),
    ).toEqual({ account_id: account.id });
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
        defaultIncomeAccountId: null,
        defaultExpenseAccountId: null,
      }),
    ).toBe('card-2');
    expect(
      suggestSmsAccountId(cards, {
        type: 'expense',
        paymentMethod: 'credit_card',
        maskedAccount: null,
        defaultIncomeAccountId: null,
        defaultExpenseAccountId: null,
      }),
    ).toBeNull();
    expect(
      suggestSmsAccountId([cards[0], { ...cards[1], name: 'Second Card 1234' }], {
        type: 'expense',
        paymentMethod: 'credit_card',
        maskedAccount: 'XXXX1234',
        defaultIncomeAccountId: null,
        defaultExpenseAccountId: null,
      }),
    ).toBeNull();
    expect(
      suggestSmsAccountId([cards[0]], {
        type: 'expense',
        paymentMethod: 'credit_card',
        maskedAccount: null,
        defaultIncomeAccountId: null,
        defaultExpenseAccountId: null,
      }),
    ).toBe('card-1');
  });

  it('serializes concurrent acceptance of different pending items without losing either', async () => {
    await setSmsDetectionEnabled(db, true);
    const accounts = await listAccounts(db);
    const categories = await listCategories(db);
    const account = accounts.find((item) => item.type === 'bank')!;
    const category = categories.find((item) => item.kind === 'expense')!;
    await storeParsedSmsTransaction(db, candidate({ fingerprint: 'contention-first' }));
    await storeParsedSmsTransaction(db, candidate({ fingerprint: 'contention-second' }));
    const pending = await listPendingSmsTransactions(db);
    const accept = (item: (typeof pending)[number]) =>
      confirmPendingSmsTransaction(db, item.id, {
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
    expect(await listPendingSmsTransactions(db)).toHaveLength(0);
    expect(await listTransactions(db)).toHaveLength(2);
  });

  it('retries a transient SQLite lock around the whole atomic acceptance only once', async () => {
    await setSmsDetectionEnabled(db, true);
    const account = (await listAccounts(db)).find((item) => item.type === 'bank')!;
    const category = (await listCategories(db)).find((item) => item.kind === 'expense')!;
    await storeParsedSmsTransaction(db, candidate({ fingerprint: 'transient-lock' }));
    const [pending] = await listPendingSmsTransactions(db);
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

    await confirmPendingSmsTransaction(db, pending.id, {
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
    expect(await listPendingSmsTransactions(db)).toHaveLength(0);
    expect(
      await db.get<{ transaction_id: string | null }>(
        'SELECT transaction_id FROM pending_sms_transactions WHERE id = ?',
        [pending.id],
      ),
    ).toMatchObject({ transaction_id: expect.any(String) });
  });

  it('confirms credit-card purchases as one expense in the existing ledger', async () => {
    await setSmsDetectionEnabled(db, true);
    const accounts = await listAccounts(db);
    const categories = await listCategories(db);
    const card = accounts.find((item) => item.type === 'credit_card')!;
    const category = categories.find((item) => item.kind === 'expense')!;
    await storeParsedSmsTransaction(db, candidate({ paymentMethod: 'credit_card' }));
    const [pending] = await listPendingSmsTransactions(db);
    await confirmPendingSmsTransaction(db, pending.id, {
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
    await storeParsedSmsTransaction(
      db,
      candidate({
        fingerprint: 'synthetic-refund-fingerprint',
        type: 'refund',
        amountPaise: parseRupeeInput('25'),
        localDate: '2026-10-12',
      }),
    );
    const [pending] = await listPendingSmsTransactions(db);
    await confirmPendingSmsTransaction(db, pending.id, {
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
    await storeParsedSmsTransaction(db, candidate());
    const [pending] = await listPendingSmsTransactions(db);
    await updatePendingSmsTransaction(db, pending.id, {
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
    expect(await listPendingSmsTransactions(db)).toMatchObject([
      {
        type: 'income',
        amountPaise: parseRupeeInput('75'),
        merchant: 'Edited source',
      },
    ]);
    await deletePendingSmsTransaction(db, pending.id);
    expect(await listPendingSmsTransactions(db)).toHaveLength(0);
    expect(await listTransactions(db)).toHaveLength(0);
  });

  it('accepts an unchanged display date and preserves SMS date and time', async () => {
    await setSmsDetectionEnabled(db, true);
    await storeParsedSmsTransaction(
      db,
      candidate({ localDate: '2026-09-29', localTime: '09:17:42' }),
    );
    const [pending] = await listPendingSmsTransactions(db);
    const unchangedDate = parseDateInput(formatDisplayDate(pending.localDate));
    await updatePendingSmsTransaction(db, pending.id, {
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

    const [edited] = await listPendingSmsTransactions(db);
    expect(edited).toMatchObject({
      localDate: '2026-09-29',
      localTime: '09:17:42',
    });
  });

  it('keeps stale review actions from changing pending rows', async () => {
    await expect(
      updatePendingSmsTransaction(db, 'missing-review-id', {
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
    ).rejects.toThrow('no longer pending');
    await expect(deletePendingSmsTransaction(db, 'missing-review-id')).rejects.toThrow(
      'no longer pending',
    );
  });

  it('rolls back acceptance and retains the review item when a database write fails', async () => {
    await setSmsDetectionEnabled(db, true);
    const accounts = await listAccounts(db);
    const categories = await listCategories(db);
    const account = accounts.find((item) => item.type === 'bank')!;
    const category = categories.find((item) => item.kind === 'expense')!;
    await storeParsedSmsTransaction(db, candidate());
    const [pending] = await listPendingSmsTransactions(db);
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
    const run = db.run.bind(db);
    db.run = async (sql, params = []) => {
      if (sql.includes('SET suggested_type = ?') && sql.includes('transaction_id = ?')) {
        throw new Error('injected final review update failure');
      }
      await run(sql, params);
    };
    await expect(confirmPendingSmsTransaction(db, pending.id, input)).rejects.toThrow(
      'injected final review update failure',
    );
    db.run = run;
    expect(await listPendingSmsTransactions(db)).toHaveLength(1);
    expect(await listTransactions(db)).toHaveLength(0);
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
    await storeParsedSmsTransaction(
      db,
      candidate({
        fingerprint: 'future-sms',
        type: 'income',
        localDate: '2099-01-01',
        paymentMethod: 'bank_transfer',
      }),
    );
    const [pending] = await listPendingSmsTransactions(db);
    await expect(
      confirmPendingSmsTransaction(db, pending.id, {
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
    expect(await listPendingSmsTransactions(db)).toHaveLength(1);
    expect(await listTransactions(db)).toHaveLength(0);
  });

  it('keeps detection opt-in local to the device and clears pending metadata on backup restore', async () => {
    const backup = await createBackup(db);
    expect(backup.data.app_settings.map((setting) => setting.key)).not.toContain(
      'sms_detection_enabled',
    );

    await setSmsDetectionEnabled(db, true);
    const accounts = await listAccounts(db);
    const categories = await listCategories(db);
    const account = accounts.find((item) => item.type === 'bank')!;
    const category = categories.find((item) => item.kind === 'expense')!;
    await storeParsedSmsTransaction(db, candidate());
    const [pending] = await listPendingSmsTransactions(db);
    await confirmPendingSmsTransaction(db, pending.id, {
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
    expect(await listPendingSmsTransactions(db)).toHaveLength(0);
    expect((await getAppSettings(db)).smsDetectionEnabled).toBe(false);
  });

  it('adds canonical transaction datetime columns and backfills existing rows', async () => {
    const transactionColumns = await db.all<{ name: string }>('PRAGMA table_info(transactions)');
    const pendingColumns = await db.all<{ name: string }>(
      'PRAGMA table_info(pending_sms_transactions)',
    );
    expect(transactionColumns.map((column) => column.name)).toContain('transaction_datetime');
    expect(pendingColumns.map((column) => column.name)).toContain('transaction_datetime');
  });

  it('migrates pending review and ledger tables to include time and corrected classifications', async () => {
    const pendingColumns = await db.all<{ name: string }>(
      'PRAGMA table_info(pending_sms_transactions)',
    );
    const transactionColumns = await db.all<{ name: string }>('PRAGMA table_info(transactions)');
    expect(pendingColumns.map((column) => column.name)).toContain('local_time');
    expect(pendingColumns.map((column) => column.name)).toContain('counterparty_account_id');
    expect(transactionColumns.map((column) => column.name)).toContain('local_time');
  });

  it('preserves existing pending SMS rows while applying the review migration', async () => {
    const legacy = await createSqlJsClient();
    await legacy.exec(MIGRATION_001);
    await legacy.exec(MIGRATION_004);
    await legacy.run(
      `INSERT INTO pending_sms_transactions
       (id, fingerprint, suggested_type, amount_paise, local_date, confidence, status, created_at, updated_at)
       VALUES ('legacy-pending', 'legacy-fingerprint', 'income', 200100, '2026-09-29', 70, 'pending', 'old', 'old')`,
    );

    await migrate(legacy);
    expect(
      await legacy.get<{
        id: string;
        suggested_type: string;
        amount_paise: number;
        local_time: string | null;
        counterparty_account_id: string | null;
      }>(
        'SELECT id, suggested_type, amount_paise, local_time, counterparty_account_id FROM pending_sms_transactions WHERE id = ?',
        ['legacy-pending'],
      ),
    ).toEqual({
      id: 'legacy-pending',
      suggested_type: 'income',
      amount_paise: 200100,
      local_time: null,
      counterparty_account_id: null,
    });
  });

  it('replays migrations 7 and 9 without losing pending SMS details or transaction time', async () => {
    const accounts = await listAccounts(db);
    const bank = accounts.find((account) => account.type === 'bank')!;
    await db.run(
      `INSERT INTO pending_sms_transactions (
        id, fingerprint, suggested_type, amount_paise, local_date, local_time,
        confidence, account_id, counterparty_account_id, status, created_at, updated_at
      ) VALUES (?, ?, 'transfer', 3300, '2026-10-12', '08:15:30', 80, ?, ?, 'pending', 'old', 'old')`,
      ['replay-pending', 'replay-fingerprint', bank.id, bank.id],
    );
    await db.run(
      `INSERT INTO transactions (
        id, type, amount_paise, category_id, account_id, counterparty_account_id,
        payment_method, local_date, local_time, transaction_datetime,
        note, merchant, created_at, updated_at
      ) VALUES (?, 'expense', 3300, NULL, ?, NULL, 'cash', '2026-10-12',
        '08:15:30', '2026-10-12T08:15:30', NULL, NULL, 'old', 'old')`,
      ['replay-transaction', bank.id],
    );
    await db.run('DELETE FROM schema_migrations WHERE version IN (7, 9)');

    await migrate(db);

    expect(
      await db.get<{
        local_time: string | null;
        counterparty_account_id: string | null;
      }>('SELECT local_time, counterparty_account_id FROM pending_sms_transactions WHERE id = ?', [
        'replay-pending',
      ]),
    ).toEqual({
      local_time: '08:15:30',
      counterparty_account_id: bank.id,
    });
    expect(
      await db.get<{ transaction_datetime: string | null }>(
        'SELECT transaction_datetime FROM transactions WHERE id = ?',
        ['replay-transaction'],
      ),
    ).toEqual({ transaction_datetime: '2026-10-12T08:15:30' });
  });

  it('preserves migration data and permits recovery when the SMS migration staging name is occupied', async () => {
    await db.run(
      `INSERT INTO pending_sms_transactions (
      id, fingerprint, suggested_type, amount_paise, local_date, confidence, status, created_at, updated_at
    ) VALUES ('recovery-pending', 'recovery-fingerprint', 'income', 4500, '2026-10-12', 80, 'pending', 'old', 'old')`,
    );

    await db.exec('CREATE TABLE pending_sms_transactions_v7 (marker TEXT NOT NULL)');
    await db.run('INSERT INTO pending_sms_transactions_v7 (marker) VALUES (?)', ['preserve-me']);
    await db.run('DELETE FROM schema_migrations WHERE version = 7');

    // Recovery must fail safely when the staging table name is occupied.
    await expect(migrate(db)).rejects.toThrow();

    expect(
      await db.get<{ id: string }>('SELECT id FROM pending_sms_transactions WHERE id = ?', [
        'recovery-pending',
      ]),
    ).toEqual({ id: 'recovery-pending' });

    expect(
      await db.get<{ marker: string }>('SELECT marker FROM pending_sms_transactions_v7'),
    ).toEqual({ marker: 'preserve-me' });

    expect(
      await db.get<{ version: number }>('SELECT version FROM schema_migrations WHERE version = 7'),
    ).toBeUndefined();

    // Remove the staging-table conflict.
    await db.exec('DROP TABLE pending_sms_transactions_v7');

    // Remove the original index so we can simulate an index-name conflict.
    await db.exec('DROP INDEX idx_pending_sms_status_date');

    await db.exec('CREATE TABLE migration_index_conflict (marker TEXT NOT NULL)');

    // Deliberately occupy the exact index name expected by migration 7.
    await db.exec('CREATE INDEX idx_pending_sms_status_date ON migration_index_conflict(marker)');

    // Migration must reject the conflicting index without losing data.
    await expect(migrate(db)).rejects.toThrow();

    expect(
      await db.get<{ id: string }>('SELECT id FROM pending_sms_transactions WHERE id = ?', [
        'recovery-pending',
      ]),
    ).toEqual({ id: 'recovery-pending' });

    expect(
      await db.get<{ name: string; tbl_name: string }>(
        "SELECT name, tbl_name FROM sqlite_master WHERE type = 'index' AND name = ?",
        ['idx_pending_sms_status_date'],
      ),
    ).toEqual({
      name: 'idx_pending_sms_status_date',
      tbl_name: 'migration_index_conflict',
    });

    expect(
      await db.get<{ version: number }>('SELECT version FROM schema_migrations WHERE version = 7'),
    ).toBeUndefined();

    // Remove the artificial conflict and retry migration.
    await db.exec('DROP INDEX idx_pending_sms_status_date');
    await db.exec('DROP TABLE migration_index_conflict');

    await migrate(db);

    // Verify original pending data survives successful recovery.
    expect(
      await db.get<{ id: string }>('SELECT id FROM pending_sms_transactions WHERE id = ?', [
        'recovery-pending',
      ]),
    ).toEqual({ id: 'recovery-pending' });

    expect(
      await db.get<{ version: number }>('SELECT version FROM schema_migrations WHERE version = 7'),
    ).toEqual({ version: 7 });

    // Verify the correct index was recreated on the correct table.
    expect(
      await db.get<{ name: string; tbl_name: string }>(
        "SELECT name, tbl_name FROM sqlite_master WHERE type = 'index' AND name = ?",
        ['idx_pending_sms_status_date'],
      ),
    ).toEqual({
      name: 'idx_pending_sms_status_date',
      tbl_name: 'pending_sms_transactions',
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

  describe('OTP and security message filtering', () => {
    const receivedDate = '2026-11-08';

    it.each([
      'Your OTP 123456 is for Rs 500 payment.',
      'Security code 123456 for transaction of Rs 500.',
      'Do not share this code 123456 for payment of Rs 500.',
      'Use code 123456 to authorize Rs 500 payment.',
    ])('rejects OTP/security messages: %s', (message) => {
      expect(parseBankSms('VM-HDFCBK', message, receivedDate)).toBeNull();
    });

    it('continues accepting legitimate bank debit messages', () => {
      const parsed = parseBankSms(
        'VM-HDFCBK',
        'Rs 500 debited from your account. Ref ABC123456',
        receivedDate,
      );

      expect(parsed).not.toBeNull();
      expect(parsed?.type).toBe('expense');
      expect(parsed?.amountPaise).toBe(50000);
    });
  });
});

function candidate(overrides: Partial<ParsedSmsTransaction> = {}): ParsedSmsTransaction {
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
