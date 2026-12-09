import { beforeEach, describe, expect, it } from '@jest/globals';
import {
  budgetProgress,
  categoryExpenseTotals,
  computeAccountBalance,
  incomeExpenseTotals,
  loanOutstanding,
  repaymentsWithRemainingBalance,
  monthlyBalance,
} from '../src/features/home/services/accounting';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import type { DbClient } from '../src/core/database/connection/adapter';
import { CURRENT_SCHEMA_VERSION, migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import { skipBankAccountOnboarding } from '../src/features/onboarding/services/bankOnboardingService';
import {
  addRepayment,
  createAccount,
  createLoan,
  createTransaction,
  getOverallMonthlyBudget,
  deleteTransaction,
  deleteRepayment,
  listAccounts,
  listBudgets,
  listCategories,
  listLoans,
  listRepayments,
  listTransactions,
  saveMonthlyBudget,
  setLoanSettled,
  settleLoan,
  updateTransaction,
} from '../src/core/database/repositories';
import { parseRupeeInput } from '../src/shared/utils/money';
import { sanitizeMerchantForPersistence } from '../src/shared/utils/merchantSanitization';
import { ValidationError } from '../src/shared/utils/validation';

describe('financial accounting', () => {
  let db: DbClient;

  beforeEach(async () => {
    db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    await skipBankAccountOnboarding(db);
  });

  it('returns a negative monthly balance when expenses exceed income', async () => {
    const accounts = await listAccounts(db);
    const categories = await listCategories(db);
    const cash = accounts.find((item) => item.type === 'cash')!;
    const food = categories.find((item) => item.kind === 'expense')!;
    await createTransaction(db, {
      type: 'expense',
      amountPaise: 34000,
      categoryId: food.id,
      accountId: cash.id,
      counterpartyAccountId: null,
      paymentMethod: 'cash',
      localDate: '2026-11-05',
      note: null,
      merchant: null,
    });
    expect(monthlyBalance(await listTransactions(db), '2026-11')).toBe(-34000);
  });

  it('sanitizes merchants on shared transaction insert and update boundaries', async () => {
    expect(sanitizeMerchantForPersistence('ABCD.EFGHIJ1')).toBeNull();
    expect(sanitizeMerchantForPersistence('merchant.ABC12')).toBeNull();
    const account = (await listAccounts(db)).find((item) => item.type === 'cash')!;
    const category = (await listCategories(db)).find((item) => item.kind === 'expense')!;
    const unsafe = await createTransaction(db, {
      type: 'expense',
      amountPaise: 1000,
      categoryId: category.id,
      accountId: account.id,
      counterpartyAccountId: null,
      paymentMethod: 'cash',
      localDate: '2026-11-05',
      note: null,
      merchant: 'merchant.ABC12',
    });
    expect(unsafe.merchant).toBeNull();

    const safe = await createTransaction(db, {
      type: 'expense',
      amountPaise: 2000,
      categoryId: category.id,
      accountId: account.id,
      counterpartyAccountId: null,
      paymentMethod: 'cash',
      localDate: '2026-11-05',
      note: null,
      merchant: 'Cafe 99',
    });
    expect(safe.merchant).toBe('Cafe 99');

    await updateTransaction(db, safe.id, {
      type: 'expense',
      amountPaise: safe.amountPaise,
      categoryId: safe.categoryId,
      accountId: safe.accountId,
      counterpartyAccountId: safe.counterpartyAccountId,
      paymentMethod: safe.paymentMethod,
      localDate: safe.localDate,
      localTime: safe.localTime,
      note: safe.note,
      merchant: 'XXXX1234',
      linkedTransactionId: safe.linkedTransactionId,
    });
    expect((await listTransactions(db)).find((item) => item.id === safe.id)?.merchant).toBeNull();
  });

  it('keeps transfers, loan principal and card bill payments out of income and expense totals', async () => {
    const accounts = await listAccounts(db);
    const categories = await listCategories(db);
    const cash = accounts.find((item) => item.type === 'cash')!;
    const bank = accounts.find((item) => item.type === 'bank')!;
    const card = await createAccount(db, {
      name: 'Test Card',
      type: 'credit_card',
      openingBalancePaise: 0,
    });
    const food = categories.find((item) => item.kind === 'expense' && item.name === 'Food')!;
    const salary = categories.find((item) => item.kind === 'income' && item.name === 'Salary')!;

    await createTransaction(db, {
      type: 'income',
      amountPaise: parseRupeeInput('5000'),
      categoryId: salary.id,
      accountId: cash.id,
      counterpartyAccountId: null,
      paymentMethod: 'cash',
      localDate: '2026-02-02',
      note: null,
      merchant: null,
    });
    await createTransaction(db, {
      type: 'income',
      amountPaise: parseRupeeInput('1000'),
      categoryId: salary.id,
      accountId: bank.id,
      counterpartyAccountId: null,
      paymentMethod: 'bank_transfer',
      localDate: '2026-02-02',
      note: null,
      merchant: null,
    });
    const foodExpense = await createTransaction(db, {
      type: 'expense',
      amountPaise: parseRupeeInput('100'),
      categoryId: food.id,
      accountId: cash.id,
      counterpartyAccountId: null,
      paymentMethod: 'cash',
      localDate: '2026-02-02',
      note: null,
      merchant: null,
    });
    await createTransaction(db, {
      type: 'transfer',
      amountPaise: parseRupeeInput('500'),
      categoryId: null,
      accountId: cash.id,
      counterpartyAccountId: bank.id,
      paymentMethod: null,
      localDate: '2026-02-02',
      note: null,
      merchant: null,
    });
    const cardExpense = await createTransaction(db, {
      type: 'expense',
      amountPaise: parseRupeeInput('300'),
      categoryId: food.id,
      accountId: card.id,
      counterpartyAccountId: null,
      paymentMethod: 'credit_card',
      localDate: '2026-02-03',
      note: null,
      merchant: null,
    });
    await createTransaction(db, {
      type: 'credit_card_payment',
      amountPaise: parseRupeeInput('100'),
      categoryId: null,
      accountId: bank.id,
      counterpartyAccountId: card.id,
      paymentMethod: null,
      localDate: '2026-02-04',
      note: null,
      merchant: null,
    });

    const transactions = await listTransactions(db);
    expect(incomeExpenseTotals(transactions)).toEqual({
      incomePaise: parseRupeeInput('6000'),
      expensePaise: parseRupeeInput('400'),
      netPaise: parseRupeeInput('5600'),
    });
    expect(computeAccountBalance(cash, transactions, [])).toBe(parseRupeeInput('4400'));
    expect(computeAccountBalance(bank, transactions, [])).toBe(parseRupeeInput('1400'));
    expect(computeAccountBalance(card, transactions, [])).toBe(parseRupeeInput('200'));
    expect(categoryExpenseTotals(transactions).get(food.id)).toBe(parseRupeeInput('400'));
    expect(foodExpense.type).toBe('expense');
    expect(cardExpense.paymentMethod).toBe('credit_card');
  });

  it('keeps loans and partial repayments outside main account balances and totals', async () => {
    const cash = (await listAccounts(db)).find((item) => item.type === 'cash')!;
    const lent = await createLoan(db, {
      direction: 'lent',
      personName: 'Asha',
      principalPaise: parseRupeeInput('1000'),
      localDate: '2026-02-02',
      dueDate: '2026-02-10',
      accountId: cash.id,
      notes: null,
    });

    const borrowed = await createLoan(db, {
      direction: 'borrowed',
      personName: 'Ravi',
      principalPaise: parseRupeeInput('500'),
      localDate: '2026-02-02',
      dueDate: null,
      accountId: cash.id,
      notes: null,
    });
    await addRepayment(db, {
      loanId: lent.id,
      amountPaise: parseRupeeInput('250'),
      localDate: '2026-02-04',
      accountId: cash.id,
      note: 'First part',
    });
    await addRepayment(db, {
      loanId: borrowed.id,
      amountPaise: parseRupeeInput('100'),
      localDate: '2026-02-04',
      accountId: cash.id,
      note: null,
    });

    const loans = await listLoans(db);
    const repayments = await listRepayments(db);
    const transactions = await listTransactions(db);
    expect(loanOutstanding(lent, repayments)).toBe(parseRupeeInput('750'));
    expect(loanOutstanding(borrowed, repayments)).toBe(parseRupeeInput('400'));
    expect(incomeExpenseTotals(transactions)).toEqual({
      incomePaise: 0,
      expensePaise: 0,
      netPaise: 0,
    });
    expect(computeAccountBalance(cash, transactions, loans)).toBe(0);
    await expect(
      addRepayment(db, {
        loanId: lent.id,
        amountPaise: parseRupeeInput('751'),
        localDate: '2026-02-05',
        accountId: cash.id,
        note: null,
      }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it('marks a fully repaid loan settled without creating a payment or changing totals', async () => {
    const cash = (await listAccounts(db)).find((item) => item.type === 'cash')!;
    const loan = await createLoan(db, {
      direction: 'lent',
      personName: 'Neha',
      principalPaise: parseRupeeInput('250'),
      localDate: '2026-02-02',
      dueDate: null,
      accountId: cash.id,
      notes: null,
    });
    await expect(setLoanSettled(db, loan.id, true)).rejects.toBeInstanceOf(ValidationError);
    await addRepayment(db, {
      loanId: loan.id,
      amountPaise: parseRupeeInput('250'),
      localDate: '2026-02-05',
      accountId: cash.id,
      note: null,
    });
    const countBefore = (await listTransactions(db)).length;
    expect((await listLoans(db)).find((item) => item.id === loan.id)?.isSettled).toBe(true);
    await setLoanSettled(db, loan.id, true);
    expect((await listLoans(db)).find((item) => item.id === loan.id)?.isSettled).toBe(true);
    expect(await listTransactions(db)).toHaveLength(countBefore);
    expect(incomeExpenseTotals(await listTransactions(db))).toEqual({
      incomePaise: 0,
      expensePaise: 0,
      netPaise: 0,
    });
  });

  it('settles through the repayment flow with one final history row for the remaining balance', async () => {
    const cash = (await listAccounts(db)).find((item) => item.type === 'cash')!;
    const loan = await createLoan(db, {
      direction: 'borrowed',
      personName: 'Mira',
      principalPaise: parseRupeeInput('250'),
      localDate: '2026-02-02',
      dueDate: null,
      accountId: cash.id,
      notes: null,
    });
    await addRepayment(db, {
      loanId: loan.id,
      amountPaise: parseRupeeInput('100'),
      localDate: '2026-02-04',
      accountId: cash.id,
      note: null,
    });
    const finalRepayment = await settleLoan(db, {
      loanId: loan.id,
      localDate: '2026-02-05',
      accountId: cash.id,
    });
    const history = (await listRepayments(db, loan.id)).reverse();
    expect(finalRepayment?.amountPaise).toBe(parseRupeeInput('150'));
    expect(history).toHaveLength(2);
    expect(
      repaymentsWithRemainingBalance(loan, history).map((item) => item.remainingBalancePaise),
    ).toEqual([parseRupeeInput('150'), 0]);
    expect((await listLoans(db)).find((item) => item.id === loan.id)?.isSettled).toBe(true);
    expect(
      await settleLoan(db, { loanId: loan.id, localDate: '2026-02-06', accountId: cash.id }),
    ).toBeNull();
    expect(await listRepayments(db, loan.id)).toHaveLength(2);
    expect(
      (await listTransactions(db)).filter((item) => item.type === 'loan_repayment'),
    ).toHaveLength(0);
    await deleteRepayment(db, finalRepayment!.id);
    expect((await listLoans(db)).find((item) => item.id === loan.id)?.isSettled).toBe(false);
    expect(loanOutstanding(loan, await listRepayments(db, loan.id))).toBe(parseRupeeInput('150'));
  });

  it('rolls back the ledger row when repayment history insertion fails', async () => {
    const cash = (await listAccounts(db)).find((item) => item.type === 'cash')!;
    const loan = await createLoan(db, {
      direction: 'lent',
      personName: 'Atomic repayment',
      principalPaise: parseRupeeInput('100'),
      localDate: '2026-02-02',
      dueDate: null,
      accountId: cash.id,
      notes: null,
    });
    const transactionsBefore = await listTransactions(db);
    await db.exec(`
      CREATE TRIGGER reject_test_repayment
      BEFORE INSERT ON loan_repayments
      BEGIN
        SELECT RAISE(ABORT, 'injected repayment history failure');
      END;
    `);

    await expect(
      addRepayment(db, {
        loanId: loan.id,
        amountPaise: parseRupeeInput('25'),
        localDate: '2026-02-03',
        accountId: cash.id,
        note: null,
      }),
    ).rejects.toThrow('injected repayment history failure');

    expect(await listRepayments(db, loan.id)).toHaveLength(0);
    expect(await listTransactions(db)).toEqual(transactionsBefore);
    expect((await listLoans(db)).find((item) => item.id === loan.id)?.isSettled).toBe(false);
    await db.exec('DROP TRIGGER reject_test_repayment');
  });

  it('deletes a confirmed transaction from the ledger and recalculates totals', async () => {
    const account = (await listAccounts(db)).find((item) => item.type === 'cash')!;
    const category = (await listCategories(db)).find((item) => item.kind === 'expense')!;
    const transaction = await createTransaction(db, {
      type: 'expense',
      amountPaise: parseRupeeInput('42'),
      categoryId: category.id,
      accountId: account.id,
      counterpartyAccountId: null,
      paymentMethod: 'cash',
      localDate: '2026-02-14',
      note: null,
      merchant: 'Synthetic test',
    });
    expect(incomeExpenseTotals(await listTransactions(db)).expensePaise).toBe(
      parseRupeeInput('42'),
    );
    await db.run(
      `INSERT INTO pending_transactions (
        id, fingerprint, suggested_type, amount_paise, local_date, confidence,
        status, transaction_id, created_at, updated_at
      ) VALUES (?, ?, 'expense', ?, '2026-02-14', 100, 'confirmed', ?, ?, ?)`,
      [
        'pending-linked',
        'delete-linked-fingerprint',
        4200,
        transaction.id,
        '2026-02-14T00:00:00.000Z',
        '2026-02-14T00:00:00.000Z',
      ],
    );
    await deleteTransaction(db, transaction.id);
    expect(await listTransactions(db)).toHaveLength(0);
    expect(
      await db.get<{ transaction_id: string | null }>(
        'SELECT transaction_id FROM pending_transactions WHERE id = ?',
        ['pending-linked'],
      ),
    ).toEqual({ transaction_id: null });
    expect(incomeExpenseTotals(await listTransactions(db)).expensePaise).toBe(0);
  });

  it('limits refunds to their original expense and protects the refunded amount on edits', async () => {
    const accounts = await listAccounts(db);
    const categories = await listCategories(db);
    const cash = accounts.find((item) => item.type === 'cash')!;
    const food = categories.find((item) => item.kind === 'expense' && item.name === 'Food')!;
    const original = await createTransaction(db, {
      type: 'expense',
      amountPaise: parseRupeeInput('100'),
      categoryId: food.id,
      accountId: cash.id,
      counterpartyAccountId: null,
      paymentMethod: 'cash',
      localDate: '2026-02-02',
      note: null,
      merchant: null,
    });
    await createTransaction(db, {
      type: 'refund',
      amountPaise: parseRupeeInput('40'),
      categoryId: null,
      accountId: cash.id,
      counterpartyAccountId: null,
      paymentMethod: 'cash',
      localDate: '2026-02-03',
      note: null,
      merchant: null,
      linkedTransactionId: original.id,
    });

    const updatedInput = {
      type: 'expense' as const,
      amountPaise: parseRupeeInput('39'),
      categoryId: food.id,
      accountId: cash.id,
      counterpartyAccountId: null,
      paymentMethod: 'cash' as const,
      localDate: '2026-02-02',
      note: null,
      merchant: null,
    };
    await expect(updateTransaction(db, original.id, updatedInput)).rejects.toBeInstanceOf(
      ValidationError,
    );
    expect(incomeExpenseTotals(await listTransactions(db)).expensePaise).toBe(
      parseRupeeInput('60'),
    );
    await expect(
      createTransaction(db, {
        type: 'refund',
        amountPaise: parseRupeeInput('61'),
        categoryId: null,
        accountId: cash.id,
        counterpartyAccountId: null,
        paymentMethod: 'cash',
        localDate: '2026-02-04',
        note: null,
        merchant: null,
        linkedTransactionId: original.id,
      }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(deleteTransaction(db, original.id)).rejects.toBeInstanceOf(ValidationError);
  });

  it('calculates monthly budgets and keeps migrated user rows intact', async () => {
    const categories = await listCategories(db);
    const accounts = await listAccounts(db);
    const food = categories.find((item) => item.kind === 'expense' && item.name === 'Food')!;
    const cash = accounts.find((item) => item.type === 'cash')!;
    await createTransaction(db, {
      type: 'expense',
      amountPaise: parseRupeeInput('75'),
      categoryId: food.id,
      accountId: cash.id,
      counterpartyAccountId: null,
      paymentMethod: 'cash',
      localDate: '2026-02-08',
      note: null,
      merchant: null,
    });
    await saveMonthlyBudget(db, {
      yearMonth: '2026-02',
      overallAmountPaise: null,
      categoryBudgets: [
        {
          categoryId: food.id,
          amountPaise: parseRupeeInput('100'),
        },
      ],
    });
    const budget = (await listBudgets(db, '2026-02'))[0]!;
    expect(budgetProgress(budget, await listTransactions(db))).toEqual({
      spentPaise: parseRupeeInput('75'),
      remainingPaise: parseRupeeInput('25'),
      percentUsed: 75,
      exceeded: false,
    });

    const priorVersion = await db.get<{ user_version: number }>('PRAGMA user_version');
    expect(priorVersion?.user_version).toBe(CURRENT_SCHEMA_VERSION);
    const categoriesAfterMigration = await listCategories(db);
    expect(
      categoriesAfterMigration.some((item) => item.kind === 'expense' && item.name === 'Bills'),
    ).toBe(true);
    expect(
      categoriesAfterMigration.some((item) => item.kind === 'income' && item.name === 'Refunds'),
    ).toBe(true);
  });

  it('stores and reads an overall monthly budget cap', async () => {
    expect(await getOverallMonthlyBudget(db, '2026-02')).toBe(0);
    await saveMonthlyBudget(db, {
      yearMonth: '2026-02',
      overallAmountPaise: parseRupeeInput('25000'),
      categoryBudgets: [],
    });
    expect(await getOverallMonthlyBudget(db, '2026-02')).toBe(parseRupeeInput('25000'));
    expect(await getOverallMonthlyBudget(db, '2026-03')).toBe(0);
  });
});
