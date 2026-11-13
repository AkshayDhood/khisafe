import { beforeEach, describe, expect, it } from '@jest/globals';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import type { DbClient, SqlValue } from '../src/core/database/connection/adapter';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import {
  addRepayment,
  clearFinancialData,
  createAccount,
  createCategory,
  createLoan,
  createTransaction,
  deleteLoan,
  listAccounts,
  listCategories,
  listLoans,
  listBudgets,
  getOverallMonthlyBudget,
  listTransactions,
  setLoanDueReminderTime,
  setSmsDetectionEnabled,
  saveMonthlyBudget,
  storeParsedSmsTransaction,
  upsertBudget,
  upsertOverallMonthlyBudget,
  updateTransaction,
  setLoanSettled,
  listRepayments,
  loanStatus,
} from '../src/core/database/repositories';
import { parseRupeeInput } from '../src/shared/utils/money';
import {
  calculatePercentage,
  monthlyBudgetFormValues,
  monthlyBudgetPreview,
  shouldShowOverallBudget,
} from '../src/features/budgets/helpers/budgetPresentation';
import { isSqliteBusyError, withSqliteBusyRetry } from '../src/core/database/connection/sqliteBusy';
import { shouldShowLoadingFeedback } from '../src/shared/utils/loadingState';
import {
  createPendingSmsRefreshCoordinator,
  pendingSmsReviewCount,
  pendingSmsReviewsChanged,
  resolvePendingSmsReviewTarget,
  shouldBlockForLoading,
  subscribePendingSmsChanges,
} from '../src/features/sms-import/utils/smsReviewNavigation';
import { createResettableInitializer } from '../src/core/database/initialization/resettableInitializer';
import {
  buildReminderWindowSchedules,
  buildLoanDueSchedules,
  parseReminderTime,
  shouldScheduleLoanDueReminder,
} from '../src/features/loans/services/loanDueReminders';
import {
  getHomeRecurringReminderPreview,
  hasHomeRecurringReminders,
} from '../src/features/home/services/recurringReminderPresentation';
import { getAppRouteState } from '../src/navigation/routeState';
import { getTransactionDefaults } from '../src/features/transactions/utils/transactionDefaults';
import { addDays, toLocalDateString, yearMonthOf } from '../src/shared/utils/dates';
import { requireNotFutureTransactionDate, ValidationError } from '../src/shared/utils/validation';
import type {
  Account,
  Category,
  LedgerTransaction,
  Loan,
  RecurringTransaction,
} from '../src/shared/types/domain';
import { parseBankSms } from '../src/features/sms-import/services/smsParser';
import { withSerializedSqliteTransaction } from '../src/core/database/transactions/sqliteTransaction';
import {
  validateLoanSettlementForm,
  validateRepaymentForm,
  validateTransactionForm,
} from '../src/features/transactions/validation/formValidation';
import { smsFailureMessage, smsStatusMessage } from '../src/shared/presentation';

describe('requested app improvements', () => {
  let db: DbClient;

  beforeEach(async () => {
    db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
  });

  it('maps SMS processing stages to concise user-facing statuses', () => {
    expect(smsStatusMessage('pending_entry_saved:success')).toBe('Waiting for your review');
    expect(smsStatusMessage('duplicate:success')).toBe('Already recorded');
    expect(smsStatusMessage('parse:failure')).toBe('Transaction could not be processed');
    expect(smsFailureMessage('unsupported_or_non_transaction')).toBe('Transaction not recognised');
    expect(smsFailureMessage('parser_failed')).toBe('Could not identify transaction type.');
  });

  it('prefills saved category budgets and hides an unset overall cap', () => {
    const budgets = [
      {
        id: 'budget-1',
        categoryId: 'food',
        yearMonth: '2026-02',
        amountPaise: 123450,
        createdAt: '',
        updatedAt: '',
      },
      {
        id: 'budget-2',
        categoryId: 'travel',
        yearMonth: '2026-02',
        amountPaise: 200000,
        createdAt: '',
        updatedAt: '',
      },
    ];
    expect(monthlyBudgetFormValues(budgets, 500000)).toEqual({
      overall: '5000.00',
      'budget:food': '1234.50',
      'budget:travel': '2000.00',
    });

    expect(monthlyBudgetFormValues(budgets, null)['budget:travel']).toBe('2000.00');
    expect(shouldShowOverallBudget(null)).toBe(false);
    expect(shouldShowOverallBudget(0)).toBe(true);
    expect(shouldShowOverallBudget(1)).toBe(true);
  });

  it('previews the overall budget first, then two category budgets, or three without an overall cap', () => {
    const budgets = Array.from({ length: 5 }, (_, index) => ({
      id: `budget-${index + 1}`,
      categoryId: `category-${index + 1}`,
      yearMonth: '2026-02',
      amountPaise: (index + 1) * 100,
      createdAt: '',
      updatedAt: '',
    }));
    expect(monthlyBudgetPreview(budgets, 1000, false)).toMatchObject({
      hasOverallBudget: true,
      visibleBudgets: budgets.slice(0, 2),
      hasMoreBudgets: true,
    });
    expect(monthlyBudgetPreview(budgets, null, false)).toMatchObject({
      hasOverallBudget: false,
      visibleBudgets: budgets.slice(0, 3),
      hasMoreBudgets: true,
    });
    expect(monthlyBudgetPreview(budgets, 1000, true)).toMatchObject({
      visibleBudgets: budgets,
      hasMoreBudgets: false,
    });
    expect(monthlyBudgetPreview(budgets.slice(0, 2), 1000, false).hasMoreBudgets).toBe(false);
  });

  it('handles zero, missing, and finite percentage inputs without division errors', () => {
    expect(calculatePercentage(0, 0)).toBe(0);
    expect(calculatePercentage(7500, 0)).toBe(75);
    expect(calculatePercentage(7500, 10000)).toBe(75);
    expect(calculatePercentage(null, 10000)).toBe(0);
    expect(calculatePercentage(7500, null)).toBe(75);
    expect(calculatePercentage(undefined, undefined)).toBe(0);
  });

  it('retries only SQLite busy errors once and preserves persistent failures', async () => {
    let attempts = 0;
    await expect(
      withSqliteBusyRetry(async () => {
        attempts += 1;
        if (attempts === 1)
          throw Object.assign(new Error('database is locked'), { code: 'ERR_SQLITE_ERROR' });
        return 'committed';
      }),
    ).resolves.toBe('committed');
    expect(attempts).toBe(2);
    expect(
      isSqliteBusyError(
        Object.assign(new Error('database is locked'), { code: 'ERR_SQLITE_ERROR' }),
      ),
    ).toBe(true);
    expect(
      isSqliteBusyError(Object.assign(new Error('write conflict'), { code: 'ERR_SQLITE_BUSY' })),
    ).toBe(true);

    attempts = 0;
    await expect(
      withSqliteBusyRetry(async () => {
        attempts += 1;
        throw Object.assign(new Error('database is locked'), { code: 'ERR_SQLITE_ERROR' });
      }),
    ).rejects.toThrow('database is locked');
    expect(attempts).toBe(2);

    attempts = 0;
    await expect(
      withSqliteBusyRetry(async () => {
        attempts += 1;
        throw new Error('constraint failed');
      }),
    ).rejects.toThrow('constraint failed');
    expect(attempts).toBe(1);
  });

  it('saves overall and category budgets together and removes blanked limits', async () => {
    const categories = (await listCategories(db)).filter((item) => item.kind === 'expense');
    const [first, second] = categories;
    await saveMonthlyBudget(db, {
      yearMonth: '2026-02',
      overallAmountPaise: 500000,
      categoryBudgets: [
        { categoryId: first.id, amountPaise: 100000 },
        { categoryId: second.id, amountPaise: 200000 },
      ],
    });
    expect(await getOverallMonthlyBudget(db, '2026-02')).toBe(500000);
    expect(await listBudgets(db, '2026-02')).toHaveLength(2);
    await saveMonthlyBudget(db, {
      yearMonth: '2026-02',
      overallAmountPaise: null,
      categoryBudgets: [
        { categoryId: first.id, amountPaise: 300000 },
        { categoryId: second.id, amountPaise: null },
      ],
    });
    expect(await getOverallMonthlyBudget(db, '2026-02')).toBe(0);
    expect(await listBudgets(db, '2026-02')).toMatchObject([
      { categoryId: first.id, amountPaise: 300000 },
    ]);
  });

  it('rejects future dates for all transaction types', async () => {
    const today = toLocalDateString();
    const tomorrow = addDays(today, 1);
    expect(() => requireNotFutureTransactionDate('expense', today, today)).not.toThrow();
    expect(() => requireNotFutureTransactionDate('income', tomorrow, today)).toThrow(
      ValidationError,
    );
    expect(() => requireNotFutureTransactionDate('expense', tomorrow, today)).toThrow(
      ValidationError,
    );
    expect(() => requireNotFutureTransactionDate('transfer', tomorrow, today)).toThrow(
      ValidationError,
    );

    const account = (await listAccounts(db)).find((item) => item.type === 'cash')!;
    const category = (await listCategories(db)).find((item) => item.kind === 'expense')!;
    const incomeCategory = (await listCategories(db)).find((item) => item.kind === 'income')!;
    await expect(
      createTransaction(db, {
        type: 'expense',
        amountPaise: parseRupeeInput('10'),
        categoryId: category.id,
        accountId: account.id,
        counterpartyAccountId: null,
        paymentMethod: 'cash',
        localDate: tomorrow,
        note: null,
        merchant: null,
      }),
    ).rejects.toBeInstanceOf(ValidationError);
    const income = await createTransaction(db, {
      type: 'income',
      amountPaise: parseRupeeInput('10'),
      categoryId: incomeCategory.id,
      accountId: account.id,
      counterpartyAccountId: null,
      paymentMethod: 'cash',
      localDate: today,
      note: null,
      merchant: null,
    });
    await expect(
      updateTransaction(db, income.id, {
        type: 'income',
        amountPaise: parseRupeeInput('10'),
        categoryId: incomeCategory.id,
        accountId: account.id,
        counterpartyAccountId: null,
        paymentMethod: 'cash',
        localDate: tomorrow,
        note: null,
        merchant: null,
      }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it('validates required transaction fields and future dates before save', () => {
    const options = {
      accounts: [
        { value: 'cash', type: 'cash' },
        { value: 'bank', type: 'bank' },
        { value: 'card', type: 'credit_card' },
      ],
      categories: [
        { value: 'food', type: 'expense' },
        { value: 'salary', type: 'income' },
      ],
      refundableTransactionIds: ['original-expense'],
      paymentMethods: ['cash', 'upi', 'credit_card'],
    };
    const validExpense = {
      type: 'expense',
      amount: '12.50',
      localDate: '02 Nov 2026',
      categoryId: 'food',
      accountId: 'cash',
      paymentMethod: 'cash',
    };
    expect(validateTransactionForm(validExpense, options, '2026-11-02')).toBeNull();
    expect(validateTransactionForm({ ...validExpense, amount: '' }, options, '2026-11-02')).toMatch(
      /amount/i,
    );
    expect(
      validateTransactionForm({ ...validExpense, categoryId: '' }, options, '2026-11-02'),
    ).toBe('Choose a category');
    expect(
      validateTransactionForm({ ...validExpense, localDate: '03 Nov 2026' }, options, '2026-11-02'),
    ).toMatch(/future/i);
    expect(
      validateTransactionForm(
        {
          ...validExpense,
          type: 'transfer',
          counterpartyAccountId: 'cash',
          categoryId: '',
        },
        options,
        '2026-11-02',
      ),
    ).toBe('Source and destination must be different');
    expect(
      validateTransactionForm(
        {
          ...validExpense,
          type: 'credit_card_payment',
          categoryId: '',
          counterpartyAccountId: 'card',
        },
        options,
        '2026-11-02',
      ),
    ).toBeNull();
  });

  it('validates repayment balance, account and date before saving or settling', () => {
    const accountIds = ['cash', 'bank'];
    const valid = { amount: '25.00', accountId: 'cash', localDate: '02 Nov 2026' };
    expect(validateRepaymentForm(valid, accountIds, 2500, '2026-11-02')).toBeNull();
    expect(
      validateRepaymentForm({ ...valid, amount: '25.01' }, accountIds, 2500, '2026-11-02'),
    ).toBe('Repayment cannot exceed the outstanding balance');
    expect(
      validateRepaymentForm({ ...valid, accountId: '' }, accountIds, 2500, '2026-11-02'),
    ).toMatch(/account/i);
    expect(
      validateRepaymentForm({ ...valid, localDate: '03 Nov 2026' }, accountIds, 2500, '2026-11-02'),
    ).toMatch(/future/i);
    expect(
      validateLoanSettlementForm(
        { accountId: 'cash', localDate: '02 Nov 2026' },
        accountIds,
        '2026-11-02',
      ),
    ).toBeNull();
    expect(
      validateLoanSettlementForm(
        { accountId: '', localDate: '02 Nov 2026' },
        accountIds,
        '2026-11-02',
      ),
    ).toMatch(/account/i);
  });

  it('checks journal mode during initialization, not inside write transactions', async () => {
    const journalQueries: string[] = [];
    const get = db.get.bind(db);
    db.get = async <T>(sql: string, params: SqlValue[] = []) => {
      if (/^PRAGMA journal_mode/i.test(sql)) {
        journalQueries.push(sql);
        return { journal_mode: 'wal' } as T;
      }
      return get<T>(sql, params);
    };
    try {
      await migrate(db, true);
      await withSerializedSqliteTransaction(
        async () => ({ db, close: async () => undefined }),
        async () => undefined,
        5000,
      );
      expect(journalQueries).toEqual(['PRAGMA journal_mode']);
    } finally {
      db.get = get;
    }
  });

  it('builds one time-only notification schedule per active loan due date and deduplicates settled loans', async () => {
    const today = '2026-05-01';
    const loans = [
      loan('lent-today', 'lent', today),
      loan('borrowed-future', 'borrowed', '2026-05-03'),
      { ...loan('settled', 'lent', today), isSettled: true },
      loan('past', 'borrowed', '2026-04-30'),
    ];
    const plans = buildLoanDueSchedules({
      loans,
      repayments: [],
      time: '09:30',
      today,
      now: new Date(2026, 4, 1, 10, 0),
    });
    expect(plans.map((plan) => plan.key)).toEqual([
      'lent-today:2026-05-01',
      'borrowed-future:2026-05-03',
    ]);
    expect(plans[0].triggerDate.getTime()).toBe(new Date(2026, 4, 1, 10, 1).getTime());
    expect(plans[1].triggerDate.getHours()).toBe(9);
    expect(plans[1].triggerDate.getMinutes()).toBe(30);
    expect(parseReminderTime('23:59')).toEqual({ hour: 23, minute: 59 });
    expect(parseReminderTime('24:00')).toBeNull();
    expect(shouldScheduleLoanDueReminder('09:30', '09:30', '09:30')).toBe(false);
    expect(shouldScheduleLoanDueReminder('09:30', null, '09:30')).toBe(false);
    expect(shouldScheduleLoanDueReminder('09:30', null, null)).toBe(true);
    expect(
      buildLoanDueSchedules({ loans, repayments: [], time: '9:30', today, now: new Date() }),
    ).toEqual([]);
    await expect(setLoanDueReminderTime(db, '9:30')).rejects.toThrow('HH:mm');
  });

  it('schedules loans and recurring reminders independently for the same date', () => {
    const today = '2026-05-01';
    const recurring: RecurringTransaction[] = ['rent', 'internet'].map((id) => ({
      id,
      type: 'expense' as const,
      amountPaise: 10000,
      categoryId: 'utilities',
      accountId: 'cash',
      paymentMethod: 'cash' as const,
      frequency: 'monthly' as const,
      nextDueDate: today,
      notes: null,
      isActive: true,
      lastNotifiedDate: null,
      createdAt: '',
      updatedAt: '',
    }));
    const plans = buildReminderWindowSchedules({
      loans: [loan('loan-a', 'lent', today), loan('loan-b', 'borrowed', today)],
      repayments: [],
      recurring,
      categoryNames: new Map([['utilities', 'Utilities']]),
      time: '09:30',
      today,
      now: new Date(2026, 4, 1, 8, 0),
    });

    expect(plans).toHaveLength(2);
    expect(plans).toEqual([
      expect.objectContaining({
        key: today,
        type: 'loan_due',
        loanIds: ['loan-a', 'loan-b'],
        recurringIds: [],
        recurringCategoryNames: [],
      }),
      expect.objectContaining({
        key: today,
        type: 'recurring_reminder',
        loanIds: [],
        recurringIds: ['rent', 'internet'],
        recurringCategoryNames: ['Utilities', 'Utilities'],
      }),
    ]);
  });

  it('limits the Home recurring reminder preview and registers the management route', () => {
    const reminders = Array.from({ length: 4 }, (_, index) => ({
      id: `reminder-${index}`,
      type: 'expense' as const,
      amountPaise: 100,
      categoryId: 'category',
      accountId: 'account',
      paymentMethod: null,
      frequency: 'monthly' as const,
      nextDueDate: '2026-05-01',
      notes: null,
      isActive: true,
      lastNotifiedDate: null,
      createdAt: '',
      updatedAt: '',
    }));

    expect(getHomeRecurringReminderPreview(reminders)).toEqual(reminders.slice(0, 3));
    expect(getHomeRecurringReminderPreview([])).toEqual([]);
    expect(hasHomeRecurringReminders(reminders)).toBe(true);
    expect(hasHomeRecurringReminders([])).toBe(false);
    expect(getAppRouteState('/recurring-reminders')).toMatchObject({
      showRecurringReminders: true,
      tab: 'settings',
    });
  });

  it('reopens persisted settled loans without duplicating or deleting repayment history', async () => {
    const today = toLocalDateString();
    const account = (await listAccounts(db)).find((item) => item.type === 'cash')!;
    const loan = await createLoan(db, {
      direction: 'lent',
      personName: 'Settled borrower',
      principalPaise: 25000,
      localDate: today,
      dueDate: null,
      accountId: account.id,
      notes: null,
    });
    await addRepayment(db, {
      loanId: loan.id,
      amountPaise: 25000,
      localDate: today,
      accountId: account.id,
      note: null,
    });
    await setLoanSettled(db, loan.id, true);
    let loans = await listLoans(db);
    expect(loans.find((item) => item.id === loan.id)?.isSettled).toBe(true);
    expect(await listRepayments(db, loan.id)).toHaveLength(1);

    await setLoanSettled(db, loan.id, false);
    loans = await listLoans(db);
    expect(loans.find((item) => item.id === loan.id)).toMatchObject({
      id: loan.id,
      direction: 'lent',
      isSettled: false,
    });
    expect(await listRepayments(db, loan.id)).toHaveLength(1);

    await expect(deleteLoan(db, loan.id)).rejects.toThrow(
      'Delete all repayments first before deleting this loan.',
    );
    expect((await listLoans(db)).some((item) => item.id === loan.id)).toBe(true);
  });

  it('clears financial rows atomically, recreates defaults, and preserves app preferences', async () => {
    const today = toLocalDateString();
    const account = (await listAccounts(db)).find((item) => item.type === 'cash')!;
    const categories = await listCategories(db);
    const seededCategoryCount = categories.length;
    const expense = categories.find((item) => item.kind === 'expense')!;
    await db.run('UPDATE accounts SET opening_balance_paise = ? WHERE id = ?', [
      parseRupeeInput('250'),
      account.id,
    ]);
    await createAccount(db, { name: 'Private account', type: 'bank', openingBalancePaise: 10000 });
    await createCategory(db, {
      name: 'Private category',
      kind: 'expense',
      icon: 'other',
      color: '#000000',
    });
    const transaction = await createTransaction(db, {
      type: 'expense',
      amountPaise: 10000,
      categoryId: expense.id,
      accountId: account.id,
      counterpartyAccountId: null,
      paymentMethod: 'cash',
      localDate: today,
      note: null,
      merchant: null,
    });
    await createTransaction(db, {
      type: 'refund',
      amountPaise: 1000,
      categoryId: expense.id,
      accountId: account.id,
      counterpartyAccountId: null,
      paymentMethod: 'cash',
      localDate: today,
      note: null,
      merchant: null,
      linkedTransactionId: transaction.id,
    });
    const loan = await createLoan(db, {
      direction: 'lent',
      personName: 'Test',
      principalPaise: 20000,
      localDate: today,
      dueDate: null,
      accountId: account.id,
      notes: null,
    });
    await addRepayment(db, {
      loanId: loan.id,
      amountPaise: 5000,
      localDate: today,
      accountId: account.id,
      note: null,
    });
    await upsertBudget(db, {
      categoryId: expense.id,
      yearMonth: yearMonthOf(today),
      amountPaise: 50000,
    });
    await upsertOverallMonthlyBudget(db, { yearMonth: yearMonthOf(today), amountPaise: 100000 });
    await setSmsDetectionEnabled(db, true);
    await setLoanDueReminderTime(db, '08:45');
    await storeParsedSmsTransaction(db, {
      fingerprint: 'clear-test-sms',
      referenceId: null,
      maskedAccount: null,
      type: 'income',
      amountPaise: 1000,
      localDate: today,
      merchant: null,
      paymentMethod: 'bank_transfer',
      confidence: 45,
      localTime: '10:15:00',
    });
    await db.run(
      `INSERT INTO recurring_transactions (
        id, type, amount_paise, category_id, account_id, payment_method, frequency,
        next_due_date, notes, is_active, last_notified_date, created_at, updated_at
      ) VALUES (?, 'expense', 100, ?, ?, 'cash', 'monthly', ?, NULL, 1, NULL, ?, ?)`,
      ['recurring-clear', expense.id, account.id, today, today, today],
    );

    await clearFinancialData(db);

    expect(await listTransactions(db)).toHaveLength(0);
    expect(await listLoans(db)).toHaveLength(0);
    for (const table of [
      'loan_repayments',
      'monthly_budgets',
      'recurring_transactions',
      'pending_sms_transactions',
    ]) {
      expect(await db.get<{ count: number }>(`SELECT COUNT(*) AS count FROM ${table}`)).toEqual({
        count: 0,
      });
    }
    const resetAccounts = await listAccounts(db);
    expect(resetAccounts).toHaveLength(4);
    expect(resetAccounts.some((item) => item.name === 'Private account')).toBe(false);
    expect(resetAccounts.every((item) => item.openingBalancePaise === 0)).toBe(true);
    const resetCategories = await listCategories(db);
    expect(resetCategories).toHaveLength(seededCategoryCount);
    expect(resetCategories.some((item) => item.name === 'Private category')).toBe(false);
    const settings = await db.all<{ key: string; value: string }>(
      'SELECT key, value FROM app_settings',
    );
    expect(settings).toContainEqual({ key: 'sms_detection_enabled', value: '1' });
    expect(settings).toContainEqual({ key: 'loan_due_reminder_time', value: '08:45' });
    expect(settings.some((item) => item.key.startsWith('overall_monthly_budget_'))).toBe(false);
  });

  it('chooses frequent transaction fields and sensible fallbacks', () => {
    const account: Account = {
      id: 'cash',
      name: 'Cash',
      type: 'cash',
      openingBalancePaise: 0,
      creditLimitPaise: null,
      isArchived: false,
      createdAt: '',
      updatedAt: '',
    };
    const category: Category = {
      id: 'food',
      name: 'Food',
      kind: 'expense',
      icon: 'food',
      color: '#000000',
      isArchived: false,
      sortOrder: 0,
      createdAt: '',
      updatedAt: '',
    };
    const tx: LedgerTransaction = {
      id: 'tx',
      type: 'expense',
      amountPaise: 100,
      categoryId: category.id,
      accountId: account.id,
      counterpartyAccountId: null,
      paymentMethod: 'upi',
      localDate: '2026-01-01',
      note: null,
      merchant: null,
      loanId: null,
      linkedTransactionId: null,
      createdAt: '',
      updatedAt: '',
    };
    expect(
      getTransactionDefaults({
        transactions: [tx, { ...tx, id: 'tx-2' }],
        categories: [category],
        accounts: [account],
        defaultExpenseAccountId: null,
      }),
    ).toEqual({ type: 'expense', categoryId: 'food', accountId: 'cash', paymentMethod: 'upi' });
    expect(
      getTransactionDefaults({
        transactions: [],
        categories: [category],
        accounts: [account],
        defaultExpenseAccountId: null,
      }),
    ).toEqual({ type: 'expense', categoryId: 'food', accountId: 'cash', paymentMethod: 'cash' });
  });

  it('shows database loading feedback only after the delay', () => {
    expect(shouldShowLoadingFeedback(true, 1000, 1399)).toBe(false);
    expect(shouldShowLoadingFeedback(true, 1000, 1400)).toBe(true);
    expect(shouldShowLoadingFeedback(false, 1000, 2000)).toBe(false);
  });

  it('reuses successful database initialization and retries a failed initialization', async () => {
    let calls = 0;
    const initialize = createResettableInitializer(async () => {
      calls += 1;
      if (calls === 1) throw new Error('initialization failed');
      return { id: calls };
    });
    const first = initialize.get();
    expect(initialize.get()).toBe(first);
    await expect(first).rejects.toThrow('initialization failed');
    const retry = initialize.get();
    expect(retry).not.toBe(first);
    await expect(retry).resolves.toEqual({ id: 2 });
    expect(initialize.get()).toBe(retry);
    expect(calls).toBe(2);
  });

  it('keeps cached screens visible during refresh and resolves exact SMS review targets', () => {
    expect(shouldBlockForLoading(true, true)).toBe(false);
    expect(shouldBlockForLoading(true, false)).toBe(true);
    const pending = [{ id: 'pending-a' }, { id: 'pending-b' }];
    expect(pendingSmsReviewCount(pending)).toBe(2);
    expect(resolvePendingSmsReviewTarget(pending, 'pending-b')).toBe(pending[1]);
    expect(resolvePendingSmsReviewTarget(pending, 'already-reviewed')).toBeNull();
    expect(
      pendingSmsReviewsChanged(
        [{ id: 'pending-a', updatedAt: 'same' }],
        [{ id: 'pending-a', updatedAt: 'same' }],
      ),
    ).toBe(false);
    expect(
      pendingSmsReviewsChanged(
        [{ id: 'pending-a', updatedAt: 'old' }],
        [{ id: 'pending-a', updatedAt: 'new' }],
      ),
    ).toBe(true);
  });

  it('subscribes to native SMS changes and cleans up the listener once', () => {
    let listener: (() => void) | null = null;
    let removed = false;
    const nativeModule = {};
    const subscription = subscribePendingSmsChanges(
      nativeModule,
      () => ({
        addListener: (_eventName, nextListener) => {
          listener = nextListener;
          return {
            remove: () => {
              removed = true;
            },
          };
        },
      }),
      () => undefined,
    );
    expect(listener).not.toBeNull();
    subscription.remove();
    expect(removed).toBe(true);

    const inactive = subscribePendingSmsChanges(
      null,
      () => {
        throw new Error('Emitter should not be created without a native module');
      },
      () => undefined,
    );
    expect(() => inactive.remove()).not.toThrow();
  });

  it('refreshes pending SMS exactly on foreground/native events and coalesces concurrent requests', async () => {
    let running = false;
    let refreshes = 0;
    const refresh = async () => {
      if (running) throw new Error('Refresh overlapped');
      running = true;
      refreshes += 1;
      await Promise.resolve();
      running = false;
    };
    const coordinator = createPendingSmsRefreshCoordinator(refresh);
    await coordinator.request();
    expect(refreshes).toBe(1);

    let releaseResolve = () => {};
    refreshes = 0;
    const blocked = createPendingSmsRefreshCoordinator(async () => {
      refreshes += 1;
      if (refreshes === 1) {
        await new Promise<void>((resolve) => {
          releaseResolve = resolve;
        });
      }
    });
    const first = blocked.request();
    const duplicateEvent = blocked.request();
    await Promise.resolve();
    expect(refreshes).toBe(1);
    releaseResolve();
    await Promise.all([first, duplicateEvent]);
    await Promise.resolve();
    expect(refreshes).toBe(2);
    blocked.stop();
  });

  it('parses the Kotak credit SMS and inserts exactly one pending review item', async () => {
    const message =
      'Received Rs.2001.00 in your Kotak Bank AC 2154 from AKSHAY BAPURAO DHOOD on 29-09-26.UPI Ref:502382747469';
    const parsed = await parseBankSms('AD-KOTAKB-S', message, '2026-09-29', '17:26:34');
    expect(parsed).toMatchObject({
      type: 'income',
      amountPaise: 200100,
      localDate: '2026-09-29',
      localTime: '17:26:34',
      referenceId: '502382747469',
      maskedAccount: 'XXXX2154',
      paymentMethod: 'upi',
    });
    expect(parsed?.fingerprint).not.toContain('AKSHAY');
    expect(parsed?.fingerprint).toMatch(/^sms-[0-9a-f]{64}$/);
    await setSmsDetectionEnabled(db, true);
    await storeParsedSmsTransaction(db, parsed!);
    await storeParsedSmsTransaction(db, parsed!);
    expect(
      await db.get<{ count: number }>(
        'SELECT COUNT(*) AS count FROM pending_sms_transactions WHERE fingerprint = ?',
        [parsed!.fingerprint],
      ),
    ).toEqual({ count: 1 });
    expect(
      await db.get<{ suggested_type: string; amount_paise: number; status: string }>(
        'SELECT suggested_type, amount_paise, status FROM pending_sms_transactions WHERE fingerprint = ?',
        [parsed!.fingerprint],
      ),
    ).toEqual({ suggested_type: 'income', amount_paise: 200100, status: 'pending' });

    const uncertain = await parseBankSms(
      'UNKNOWN',
      'Received INR 15.00 but the account was also debited',
      '2026-09-29',
    );
    expect(uncertain?.confidence).toBeLessThan(75);
    await storeParsedSmsTransaction(db, uncertain!);
    expect(
      await db.get<{ status: string; confidence: number }>(
        'SELECT status, confidence FROM pending_sms_transactions WHERE fingerprint = ?',
        [uncertain!.fingerprint],
      ),
    ).toMatchObject({ status: 'pending', confidence: expect.any(Number) });
    expect(
      (await db.get<{ confidence: number }>(
        'SELECT confidence FROM pending_sms_transactions WHERE fingerprint = ?',
        [uncertain!.fingerprint],
      ))!.confidence,
    ).toBeLessThan(75);
  });

  it('classifies transfers and card payments for review and keeps ambiguous alerts uncertain', async () => {
    expect(
      await parseBankSms(
        'VM-KOTAKB',
        'IMPS transfer of Rs.500.00 on 29-09-26 Ref:ABC123456',
        '2026-09-29',
        '09:30:12',
      ),
    ).toMatchObject({ type: 'transfer', amountPaise: 50000, localTime: '09:30:12' });
    expect(
      await parseBankSms(
        'VM-HDFCBK',
        'Rs.500.00 paid for credit card bill on 29-09-26',
        '2026-09-29',
      ),
    ).toMatchObject({ type: 'credit_card_payment', amountPaise: 50000 });
    for (const wording of [
      'Paid Rs.500.00 using CREDIT CARD on 29-09-26',
      'Paid Rs.500.00 using Credit Card UPI on 29-09-26',
      'Paid Rs.500.00 using credit card on 29-09-26',
    ]) {
      expect((await parseBankSms('VM-BANK', wording, '2026-09-29'))?.paymentMethod).toBe(
        'credit_card',
      );
    }
    expect(
      (await parseBankSms('VM-BANK', 'Paid Rs.500.00 using DEBIT CARD', '2026-09-29'))
        ?.paymentMethod,
    ).toBe('debit_card');
    expect(
      (await parseBankSms('VM-BANK', 'Paid Rs.500.00 by UPI', '2026-09-29'))?.paymentMethod,
    ).toBe('upi');
    for (const rail of ['NEFT', 'IMPS', 'RTGS', 'bank transfer']) {
      expect(
        (await parseBankSms('VM-BANK', `Paid Rs.500.00 using ${rail}`, '2026-09-29'))
          ?.paymentMethod,
      ).toBe('bank_transfer');
    }
    const uncertain = await parseBankSms(
      'VM-KOTAKB',
      'Bank transaction amount Rs.25.00',
      '2026-09-29',
    );
    expect(uncertain).toMatchObject({ type: 'expense', confidence: expect.any(Number) });
    expect(uncertain!.confidence).toBeLessThan(75);
    expect(await parseBankSms('VM-KOTAKB', 'Loan EMI Rs.500.00 debited', '2026-09-29')).toBeNull();
  });
});

function loan(id: string, direction: Loan['direction'], dueDate: string): Loan {
  return {
    id,
    direction,
    personName: 'Loan',
    principalPaise: 1000,
    localDate: '2026-01-01',
    dueDate,
    accountId: 'cash',
    notes: null,
    isSettled: false,
    createdAt: '',
    updatedAt: '',
  };
}
