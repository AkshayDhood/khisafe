import { beforeEach, describe, expect, it } from '@jest/globals';
import type { DbClient } from '../src/core/database/connection/adapter';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import {
  createAccount,
  createTransaction,
  getAccountBalancesAndDues,
  getPaymentMethodBreakdown,
  getTransaction,
  listAccounts,
  listCategories,
  listTransactions,
  updateTransaction,
} from '../src/core/database/repositories';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import {
  computeAccountBalance,
  creditCardDues,
  incomeExpenseTotals,
} from '../src/features/home/services/accounting';
import {
  transactionFormOptionsFromFields,
  validateTransactionForm,
} from '../src/features/transactions/validation/formValidation';
import { labelForType, methodLabel } from '../src/shared/presentation';
import { PAYMENT_OPTIONS } from '../src/shared/utils/constants';
import { parseRupeeInput } from '../src/shared/utils/money';
import { skipBankAccountOnboarding } from '../src/features/onboarding/services/bankOnboardingService';

describe('bank_transfer payment method end-to-end', () => {
  let db: DbClient;

  beforeEach(async () => {
    db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    await skipBankAccountOnboarding(db);
  });

  it('persists payment_method = bank_transfer on expense creation and preserves it on retrieval', async () => {
    const accounts = await listAccounts(db);
    const categories = await listCategories(db);
    const bank = accounts.find((item) => item.type === 'bank')!;
    const expenseCat = categories.find((item) => item.kind === 'expense')!;

    const created = await createTransaction(db, {
      type: 'expense',
      amountPaise: parseRupeeInput('1250'),
      categoryId: expenseCat.id,
      accountId: bank.id,
      counterpartyAccountId: null,
      paymentMethod: 'bank_transfer',
      localDate: '2026-11-15',
      note: 'NEFT vendor payment',
      merchant: 'Vendor',
    });

    expect(created.type).toBe('expense');
    expect(created.paymentMethod).toBe('bank_transfer');
    expect(created.accountId).toBe(bank.id);

    const fetched = await getTransaction(db, created.id);
    expect(fetched).toMatchObject({
      id: created.id,
      type: 'expense',
      paymentMethod: 'bank_transfer',
      accountId: bank.id,
    });

    const listed = await listTransactions(db, { accountId: bank.id });
    expect(listed).toHaveLength(1);
    expect(listed[0]?.paymentMethod).toBe('bank_transfer');
  });

  it('displays Bank Transfer rather than Credit Card in presentation helpers and breakdowns', async () => {
    const accounts = await listAccounts(db);
    const categories = await listCategories(db);
    const bank = accounts.find((item) => item.type === 'bank')!;
    const expenseCat = categories.find((item) => item.kind === 'expense')!;

    const created = await createTransaction(db, {
      type: 'expense',
      amountPaise: parseRupeeInput('500'),
      categoryId: expenseCat.id,
      accountId: bank.id,
      counterpartyAccountId: null,
      paymentMethod: 'bank_transfer',
      localDate: '2026-11-15',
      note: null,
      merchant: null,
    });

    expect(labelForType(created.type)).toBe('Expense');
    expect(methodLabel(created.paymentMethod!)).toBe('Bank Transfer');
    expect(methodLabel(created.paymentMethod!)).not.toBe('Credit Card');

    const breakdown = await getPaymentMethodBreakdown(db, '2026-11-01', '2026-11-30');
    expect(breakdown.get('bank_transfer')).toBe(parseRupeeInput('500'));
    expect(breakdown.has('credit_card')).toBe(false);
  });

  it('validates bank_transfer in transaction form options without converting type or method', () => {
    const options = transactionFormOptionsFromFields([
      {
        key: 'accountId',
        options: [{ label: 'Bank Account', value: 'bank-1', type: 'bank' }],
      },
      {
        key: 'categoryId',
        options: [{ label: 'Groceries', value: 'cat-1', type: 'expense' }],
      },
      {
        key: 'paymentMethod',
        options: PAYMENT_OPTIONS,
      },
    ]);

    const error = validateTransactionForm(
      {
        type: 'expense',
        amount: '250.00',
        categoryId: 'cat-1',
        accountId: 'bank-1',
        paymentMethod: 'bank_transfer',
        localDate: '15 Nov 2026',
      },
      options,
      '2026-11-15',
    );
    expect(error).toBeNull();
  });

  it('preserves and updates payment_method accurately when editing an expense', async () => {
    const accounts = await listAccounts(db);
    const categories = await listCategories(db);
    const bank = accounts.find((item) => item.type === 'bank')!;
    const expenseCat = categories.find((item) => item.kind === 'expense')!;

    const created = await createTransaction(db, {
      type: 'expense',
      amountPaise: parseRupeeInput('400'),
      categoryId: expenseCat.id,
      accountId: bank.id,
      counterpartyAccountId: null,
      paymentMethod: 'upi',
      localDate: '2026-11-15',
      note: null,
      merchant: null,
    });

    await updateTransaction(db, created.id, {
      type: 'expense',
      amountPaise: parseRupeeInput('400'),
      categoryId: expenseCat.id,
      accountId: bank.id,
      counterpartyAccountId: null,
      paymentMethod: 'bank_transfer',
      localDate: '2026-11-15',
      note: 'Updated to IMPS',
      merchant: null,
    });

    let updated = await getTransaction(db, created.id);
    expect(updated?.paymentMethod).toBe('bank_transfer');
    expect(updated?.type).toBe('expense');

    // Editing another field preserves bank_transfer
    await updateTransaction(db, created.id, {
      type: 'expense',
      amountPaise: parseRupeeInput('450'),
      categoryId: expenseCat.id,
      accountId: bank.id,
      counterpartyAccountId: null,
      paymentMethod: 'bank_transfer',
      localDate: '2026-11-15',
      note: 'Amount adjusted',
      merchant: null,
    });

    updated = await getTransaction(db, created.id);
    expect(updated?.paymentMethod).toBe('bank_transfer');
    expect(updated?.amountPaise).toBe(parseRupeeInput('450'));
  });

  it('keeps existing credit_card expense, transfer, and credit_card_payment behaviors intact', async () => {
    const accounts = await listAccounts(db);
    const categories = await listCategories(db);
    const bank = accounts.find((item) => item.type === 'bank')!;
    const bank2 = await createAccount(db, {
      name: 'Secondary Bank',
      type: 'bank',
      openingBalancePaise: 0,
    });
    const card =
      accounts.find((item) => item.type === 'credit_card') ??
      (await createAccount(db, {
        name: 'Test Card',
        type: 'credit_card',
        openingBalancePaise: 0,
      }));
    const expenseCat = categories.find((item) => item.kind === 'expense')!;

    // 1. Expense on credit_card account still normalizes to credit_card payment method
    const cardExpense = await createTransaction(db, {
      type: 'expense',
      amountPaise: parseRupeeInput('300'),
      categoryId: expenseCat.id,
      accountId: card.id,
      counterpartyAccountId: null,
      paymentMethod: 'credit_card',
      localDate: '2026-11-15',
      note: null,
      merchant: null,
    });
    expect(cardExpense.type).toBe('expense');
    expect(cardExpense.paymentMethod).toBe('credit_card');

    // 2. Own-account transfer moves funds without counting as expense
    const transfer = await createTransaction(db, {
      type: 'transfer',
      amountPaise: parseRupeeInput('1000'),
      categoryId: null,
      accountId: bank.id,
      counterpartyAccountId: bank2.id,
      paymentMethod: null,
      localDate: '2026-11-15',
      note: null,
      merchant: null,
    });
    expect(transfer.type).toBe('transfer');
    expect(transfer.accountId).toBe(bank.id);
    expect(transfer.counterpartyAccountId).toBe(bank2.id);

    // 3. Credit card bill payment reduces card due without counting as expense
    const cardPayment = await createTransaction(db, {
      type: 'credit_card_payment',
      amountPaise: parseRupeeInput('100'),
      categoryId: null,
      accountId: bank.id,
      counterpartyAccountId: card.id,
      paymentMethod: null,
      localDate: '2026-11-15',
      note: null,
      merchant: null,
    });
    expect(cardPayment.type).toBe('credit_card_payment');
    expect(cardPayment.counterpartyAccountId).toBe(card.id);

    const txs = await listTransactions(db);
    expect(incomeExpenseTotals(txs)).toEqual({
      incomePaise: 0,
      expensePaise: parseRupeeInput('300'),
      netPaise: -parseRupeeInput('300'),
    });
    expect(computeAccountBalance(bank, txs, [])).toBe(-parseRupeeInput('1100'));
    expect(computeAccountBalance(bank2, txs, [])).toBe(parseRupeeInput('1000'));
    expect(computeAccountBalance(card, txs, [])).toBe(parseRupeeInput('200'));
    const accountsWithCard = [...accounts.filter((account) => account.id !== card.id), card, bank2];
    expect(creditCardDues(accountsWithCard, txs, [])).toBe(parseRupeeInput('200'));

    const sqlBalances = await getAccountBalancesAndDues(db, accountsWithCard);
    expect(sqlBalances.dues).toBe(parseRupeeInput('200'));
  });
});
