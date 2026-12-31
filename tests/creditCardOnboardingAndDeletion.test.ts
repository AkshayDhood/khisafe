import { describe, expect, it } from '@jest/globals';
import type { DbClient } from '../src/core/database/connection/adapter';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import {
  createAccount,
  deleteAccount,
  getAccount,
  listAccounts,
} from '../src/core/database/repositories/accounts';
import {
  addLoanAmount,
  addRepayment,
  createLoan,
  listLoanActivities,
  listRepayments,
} from '../src/core/database/repositories/loans';
import {
  getAppSettings,
  setDefaultAccount,
  setLastUsedAccountForPaymentMethod,
} from '../src/core/database/repositories/settings';
import {
  createRecurring,
  listRecurring,
  recordRecurringOccurrence,
} from '../src/core/database/repositories/recurring';
import {
  createTransaction,
  getAccountBalancesAndDues,
  getTransaction,
  listTransactions,
} from '../src/core/database/repositories/transactions';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import {
  completeCreditCardOnboarding,
  shouldShowCreditCardOnboarding,
  skipCreditCardOnboarding,
} from '../src/features/onboarding/services/creditCardOnboardingService';
import {
  completeBankAccountOnboarding,
  skipBankAccountOnboarding,
} from '../src/features/onboarding/services/bankOnboardingService';
import { parseAndValidateBackup, createBackup, restoreBackup } from '../src/services/backup/backup';
import { listCategories } from '../src/core/database/repositories/categories';
import { toLocalDateString } from '../src/shared/utils/dates';

async function freshDb(): Promise<DbClient> {
  const db = await createSqlJsClient();
  await migrate(db);
  await seedIfEmpty(db);
  return db;
}

async function netWorth(db: DbClient): Promise<number> {
  const { accountBalances } = await getAccountBalancesAndDues(db, await listAccounts(db));
  return accountBalances.reduce(
    (sum, item) => sum + (item.account.type === 'credit_card' ? -item.balance : item.balance),
    0,
  );
}

describe('credit card onboarding', () => {
  it('seeds only Cash and creates custom cards without a generic card', async () => {
    const db = await freshDb();
    expect((await listAccounts(db)).map((account) => account.type)).toEqual(['cash']);
    expect((await getAppSettings(db)).creditCardOnboardingCompleted).toBe(false);

    await completeBankAccountOnboarding(db, {
      entries: [{ institutionCode: 'HDFC', openingBalancePaise: 0 }],
    });
    expect(
      shouldShowCreditCardOnboarding({
        locked: false,
        busy: false,
        snapshot: await getAppSettings(db),
      }),
    ).toBe(true);

    const created = await completeCreditCardOnboarding(db, [
      {
        name: 'Regalia',
        openingBalancePaise: 12_000,
        creditLimitPaise: 500_000,
        lastFourDigits: '1234',
      },
      {
        name: 'Amazon Pay',
        openingBalancePaise: 0,
        creditLimitPaise: null,
        lastFourDigits: null,
      },
    ]);
    expect(created).toHaveLength(2);
    expect((await listAccounts(db)).some((account) => account.name === 'Credit Card')).toBe(false);
    expect((await getAppSettings(db)).creditCardOnboardingCompleted).toBe(true);
  });

  it('skips idempotently with exactly one generic card', async () => {
    const db = await freshDb();
    await skipBankAccountOnboarding(db);
    await Promise.all([skipCreditCardOnboarding(db), skipCreditCardOnboarding(db)]);
    await skipCreditCardOnboarding(db);
    expect(
      (await listAccounts(db)).filter(
        (account) => account.type === 'credit_card' && account.name === 'Credit Card',
      ),
    ).toHaveLength(1);
  });

  it('initializes credit card onboarding independently and preserves existing completion', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await db.run(
      `INSERT INTO accounts (id, name, type, opening_balance_paise, is_archived, created_at, updated_at)
       VALUES ('existing-cash', 'Cash', 'cash', 0, 0, '2026-01-01', '2026-01-01')`,
    );
    await db.run(
      "INSERT INTO app_settings (key, value) VALUES ('bank_account_onboarding_completed', '1')",
    );
    await seedIfEmpty(db);
    expect((await getAppSettings(db)).bankAccountOnboardingCompleted).toBe(true);
    expect((await getAppSettings(db)).creditCardOnboardingCompleted).toBe(false);

    await db.run(
      "UPDATE app_settings SET value = '1' WHERE key = 'credit_card_onboarding_completed'",
    );
    await seedIfEmpty(db);
    expect((await getAppSettings(db)).creditCardOnboardingCompleted).toBe(true);
  });
});

describe('atomic account and credit card deletion', () => {
  it('never deletes Cash', async () => {
    const db = await freshDb();
    const cash = (await listAccounts(db)).find((account) => account.type === 'cash')!;
    await expect(deleteAccount(db, cash.id)).rejects.toThrow('Cash accounts cannot be deleted');
    expect(await getAccount(db, cash.id)).toBeDefined();
  });

  it('deletes the last Bank into Cash and migrates loans, recurring, SMS, settings, and transfer history', async () => {
    const db = await freshDb();
    const cash = (await listAccounts(db)).find((account) => account.type === 'cash')!;
    const bank = await createAccount(db, {
      name: 'Only Bank',
      type: 'bank',
      openingBalancePaise: 25_000,
    });
    await skipBankAccountOnboarding(db);
    await setDefaultAccount(db, cash.id);
    await setLastUsedAccountForPaymentMethod(db, 'bank_transfer', bank.id);
    const expenseCategory = (await listCategories(db)).find(
      (category) => category.kind === 'expense',
    )!;
    const recurring = await createRecurring(db, {
      type: 'expense',
      amountPaise: 1_000,
      categoryId: expenseCategory.id,
      accountId: bank.id,
      paymentMethod: 'bank_transfer',
      frequency: 'monthly',
      nextDueDate: toLocalDateString(),
      notes: 'Monthly',
    });
    const transfer = await createTransaction(db, {
      type: 'transfer',
      amountPaise: 8_000,
      accountId: cash.id,
      counterpartyAccountId: bank.id,
      localDate: toLocalDateString(),
    });
    const loan = await createLoan(db, {
      direction: 'lent',
      personName: 'Loan person',
      principalPaise: 10_000,
      localDate: toLocalDateString(),
      accountId: bank.id,
    });
    await addLoanAmount(db, {
      loanId: loan.id,
      amountPaise: 2_000,
      localDate: toLocalDateString(),
      accountId: bank.id,
      note: null,
    });
    await addRepayment(db, {
      loanId: loan.id,
      amountPaise: 1_000,
      localDate: toLocalDateString(),
      accountId: bank.id,
      note: null,
    });

    const timestamp = new Date().toISOString();
    await db.run(
      `INSERT INTO pending_transactions (
        id, fingerprint, suggested_type, amount_paise, local_date, account_id,
        counterparty_account_id, confidence, status, created_at, updated_at
      ) VALUES
        ('sms-bank', 'sms-bank-fp', 'transfer', 1000, ?, ?, ?, 90, 'pending', ?, ?),
        ('sms-cash', 'sms-cash-fp', 'transfer', 1000, ?, ?, NULL, 90, 'pending', ?, ?)`,
      [
        toLocalDateString(),
        bank.id,
        cash.id,
        timestamp,
        timestamp,
        toLocalDateString(),
        cash.id,
        timestamp,
        timestamp,
      ],
    );
    const beforeNet = await netWorth(db);
    await deleteAccount(db, bank.id);

    expect(await getAccount(db, bank.id)).toBeUndefined();
    expect((await getAccount(db, cash.id))?.openingBalancePaise).toBe(25_000);
    expect(await netWorth(db)).toBe(beforeNet);
    expect(await getTransaction(db, transfer.id)).toMatchObject({
      accountId: cash.id,
      counterpartyAccountId: cash.id,
    });
    expect((await listRecurring(db)).find((item) => item.id === recurring.id)).toMatchObject({
      accountId: cash.id,
      paymentMethod: 'cash',
    });
    await recordRecurringOccurrence(db, recurring.id, toLocalDateString());
    expect((await listTransactions(db)).some((item) => item.accountId === cash.id)).toBe(true);
    expect((await listLoanActivities(db, loan.id))[0]?.accountId).toBe(cash.id);
    expect((await listRepayments(db, loan.id))[0]?.accountId).toBe(cash.id);
    expect(
      await db.get<{ account_id: string; counterparty_account_id: string }>(
        'SELECT account_id, counterparty_account_id FROM pending_transactions WHERE id = ?',
        ['sms-bank'],
      ),
    ).toEqual({ account_id: cash.id, counterparty_account_id: cash.id });
    const settings = await getAppSettings(db);
    expect(settings.defaultAccountId).toBe(cash.id);
    expect(settings.bankAccountOnboardingCompleted).toBe(true);
  });

  it('rejects deleting the default or last Credit Card, and preserves purchases, refunds, bill payments, and net worth when deleting a non-default Card', async () => {
    const db = await freshDb();
    const cash = (await listAccounts(db)).find((account) => account.type === 'cash')!;
    await db.run('UPDATE accounts SET opening_balance_paise = 100000 WHERE id = ?', [cash.id]);
    const defaultCard = await createAccount(db, {
      name: 'Default Card',
      type: 'credit_card',
      openingBalancePaise: 5_000,
    });
    const card = await createAccount(db, {
      name: 'Secondary Card',
      type: 'credit_card',
      openingBalancePaise: 20_000,
    });
    await setDefaultAccount(db, cash.id);
    await db.run(
      `INSERT INTO app_settings (key, value) VALUES ('default_credit_card_id', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      [defaultCard.id],
    );

    // Default credit card cannot be deleted
    await expect(deleteAccount(db, defaultCard.id)).rejects.toThrow(
      'Default credit card cannot be deleted',
    );

    const expenseCategory = (await listCategories(db)).find(
      (category) => category.kind === 'expense',
    )!;
    const purchase = await createTransaction(db, {
      type: 'expense',
      amountPaise: 30_000,
      accountId: card.id,
      categoryId: expenseCategory.id,
      paymentMethod: 'credit_card',
      localDate: toLocalDateString(),
      note: 'Card purchase',
    });
    const refund = await createTransaction(db, {
      type: 'refund',
      amountPaise: 5_000,
      accountId: card.id,
      categoryId: expenseCategory.id,
      paymentMethod: 'credit_card',
      linkedTransactionId: purchase.id,
      localDate: toLocalDateString(),
    });
    const payment = await createTransaction(db, {
      type: 'credit_card_payment',
      amountPaise: 10_000,
      accountId: cash.id,
      counterpartyAccountId: card.id,
      localDate: toLocalDateString(),
      note: 'Card bill',
    });
    await setLastUsedAccountForPaymentMethod(db, 'credit_card', card.id);
    const beforeNet = await netWorth(db);

    // Non-default card can be deleted into defaultCard
    await deleteAccount(db, card.id);

    expect(await netWorth(db)).toBe(beforeNet);
    expect(await getTransaction(db, purchase.id)).toMatchObject({
      type: 'expense',
      accountId: defaultCard.id,
      paymentMethod: 'credit_card',
      note: 'Card purchase',
    });
    expect(await getTransaction(db, refund.id)).toMatchObject({
      type: 'refund',
      accountId: defaultCard.id,
      linkedTransactionId: purchase.id,
    });
    expect(await getTransaction(db, payment.id)).toMatchObject({
      type: 'credit_card_payment',
      accountId: cash.id,
      counterpartyAccountId: defaultCard.id,
    });
    expect((await getAppSettings(db)).defaultCreditCardId).toBe(defaultCard.id);
    expect((await getAccount(db, defaultCard.id))?.openingBalancePaise).toBe(25_000);
  });

  it('moves a deleted Card to another Card and preserves the card opening balance', async () => {
    const db = await freshDb();
    const oldCard = await createAccount(db, {
      name: 'Old Card',
      type: 'credit_card',
      openingBalancePaise: 15_000,
    });
    const newCard = await createAccount(db, {
      name: 'New Card',
      type: 'credit_card',
      openingBalancePaise: 5_000,
    });
    const beforeNet = await netWorth(db);
    await deleteAccount(db, oldCard.id);
    expect((await getAccount(db, newCard.id))?.openingBalancePaise).toBe(20_000);
    expect(await netWorth(db)).toBe(beforeNet);
  });

  it('prefers another active Bank and replaces or clears every account-valued setting', async () => {
    const db = await freshDb();
    const oldBank = await createAccount(db, {
      name: 'Old Bank',
      type: 'bank',
      openingBalancePaise: 7_000,
    });
    const fallbackBank = await createAccount(db, {
      name: 'Fallback Bank',
      type: 'bank',
      openingBalancePaise: 3_000,
    });
    await db.run(
      `INSERT INTO app_settings (key, value) VALUES
       ('default_account_id', ?),
       ('default_expense_account_id', ?),
       ('default_income_account_id', ?),
       ('last_used_account_cash', ?),
       ('last_used_account_upi', ?),
       ('last_used_account_debit_card', ?),
       ('last_used_account_credit_card', ?),
       ('last_used_account_bank_transfer', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      [fallbackBank.id, ...Array.from({ length: 7 }, () => oldBank.id)],
    );

    await deleteAccount(db, oldBank.id);

    expect((await getAccount(db, fallbackBank.id))?.openingBalancePaise).toBe(10_000);
    const settings = await db.all<{ key: string; value: string }>(
      `SELECT key, value FROM app_settings
       WHERE key IN (
         'default_account_id',
         'last_used_account_cash', 'last_used_account_upi', 'last_used_account_debit_card',
         'last_used_account_credit_card', 'last_used_account_bank_transfer'
       )`,
    );
    const values = Object.fromEntries(settings.map((row) => [row.key, row.value]));
    expect(values.default_account_id).toBe(fallbackBank.id);
    expect(values.last_used_account_cash).toBe('');
    expect(values.last_used_account_upi).toBe(fallbackBank.id);
    expect(values.last_used_account_debit_card).toBe(fallbackBank.id);
    expect(values.last_used_account_credit_card).toBe('');
    expect(values.last_used_account_bank_transfer).toBe(fallbackBank.id);
  });

  it('uses the selected active Cash account deterministically when no same-type account remains', async () => {
    const db = await freshDb();
    const firstCash = (await listAccounts(db)).find((account) => account.type === 'cash')!;
    const selectedCash = await createAccount(db, {
      name: 'Selected Cash',
      type: 'cash',
      openingBalancePaise: 5_000,
    });
    const bank = await createAccount(db, {
      name: 'Last Bank',
      type: 'bank',
      openingBalancePaise: 2_000,
    });
    await setDefaultAccount(db, selectedCash.id);
    await deleteAccount(db, bank.id);
    expect((await getAccount(db, firstCash.id))?.openingBalancePaise).toBe(0);
    expect((await getAccount(db, selectedCash.id))?.openingBalancePaise).toBe(7_000);
  });

  it('rolls back references, opening balances, and settings when deletion fails', async () => {
    const db = await freshDb();
    const cash = (await listAccounts(db)).find((account) => account.type === 'cash')!;
    const bank = await createAccount(db, {
      name: 'Rollback Bank',
      type: 'bank',
      openingBalancePaise: 10_000,
    });
    await setDefaultAccount(db, cash.id);
    const originalNet = await netWorth(db);
    await db.exec(
      `CREATE TRIGGER reject_account_delete BEFORE DELETE ON accounts
       WHEN OLD.id = '${bank.id}'
       BEGIN SELECT RAISE(ABORT, 'injected deletion failure'); END`,
    );

    await expect(deleteAccount(db, bank.id)).rejects.toThrow('injected deletion failure');
    expect(await getAccount(db, bank.id)).toBeDefined();
    expect((await getAccount(db, cash.id))?.openingBalancePaise).toBe(0);
    expect((await getAppSettings(db)).defaultAccountId).toBe(cash.id);
    expect(await netWorth(db)).toBe(originalNet);
  });

  it('exports and restores migrated account references without stale deleted IDs', async () => {
    const db = await freshDb();
    await skipBankAccountOnboarding(db);
    const cash = (await listAccounts(db)).find((account) => account.type === 'cash')!;
    const bank = (await listAccounts(db)).find((account) => account.type === 'bank')!;
    await setDefaultAccount(db, cash.id);
    await deleteAccount(db, bank.id);

    const restored = await freshDb();
    await restoreBackup(restored, parseAndValidateBackup(JSON.stringify(await createBackup(db))));
    expect((await listAccounts(restored)).some((account) => account.id === bank.id)).toBe(false);
    expect(Object.values(await getAppSettings(restored)).some((value) => value === bank.id)).toBe(
      false,
    );
  });
});
