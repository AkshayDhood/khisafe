import { describe, expect, it } from '@jest/globals';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import { migrate } from '../src/core/database/initialization/migrate';
import { archiveAccount, createAccount } from '../src/core/database/repositories/accounts';
import { createCategory } from '../src/core/database/repositories/categories';
import {
  createTransaction,
  getAccountBalancesAndDues,
  listAccounts,
  listTransactions,
} from '../src/core/database/repositories';
import {
  formatAccountSubtitle,
  formatAccountTransactionDirection,
  groupActiveAccountsForHome,
} from '../src/features/home/services/accountOverview';
import {
  computeAccountBalance,
  incomeExpenseTotals,
} from '../src/features/home/services/accounting';
import { getAppRouteState } from '../src/navigation/routeState';
import { formatPaise } from '../src/shared/utils/format';

describe('Phase 7: Home Account Visibility & Account-wise Transaction History', () => {
  it('1-3 & 11. groups active regular accounts and credit cards, excludes archived, formats metadata, and handles empty state', async () => {
    const db = await createSqlJsClient();
    await migrate(db);

    expect(groupActiveAccountsForHome([])).toEqual({
      cashAccounts: [],
      bankAccounts: [],
      creditCardAccounts: [],
    });

    const cash = await createAccount(db, {
      name: 'Wallet',
      type: 'cash',
      openingBalancePaise: 10_000,
    });
    const hdfc = await createAccount(db, {
      name: 'HDFC Salary',
      type: 'bank',
      openingBalancePaise: 250_000,
      institutionCode: 'HDFC',
      institutionName: 'HDFC Bank',
      lastFourDigits: '1234',
    });
    const sbiArchived = await createAccount(db, {
      name: 'SBI Old',
      type: 'bank',
      openingBalancePaise: 50_000,
      institutionCode: 'SBI',
      institutionName: 'State Bank of India',
      lastFourDigits: '9999',
    });
    await archiveAccount(db, sbiArchived.id, true);
    const card = await createAccount(db, {
      name: 'ICICI Coral',
      type: 'credit_card',
      openingBalancePaise: 0,
      creditLimitPaise: 500_000,
      institutionCode: 'ICICI',
      institutionName: 'ICICI Bank',
      lastFourDigits: '4321',
    });

    const allAccounts = await listAccounts(db, true);
    const { accountBalances } = await getAccountBalancesAndDues(db, allAccounts);
    const grouped = groupActiveAccountsForHome(accountBalances);

    expect(grouped.cashAccounts.map((item) => item.account.id)).toEqual([cash.id]);
    expect(grouped.bankAccounts.map((item) => item.account.id)).toEqual([hdfc.id]);
    expect(grouped.creditCardAccounts.map((item) => item.account.id)).toEqual([card.id]);
    expect(grouped.bankAccounts.some((item) => item.account.id === sbiArchived.id)).toBe(false);

    expect(formatAccountSubtitle(cash)).toBe('Cash');
    expect(formatAccountSubtitle(hdfc)).toBe('HDFC Bank · •••• 1234');
    expect(formatAccountSubtitle(card)).toBe('ICICI Bank · •••• 4321');
  });

  it('4-10 & 12. computes authoritative balances/dues, shows transfers & card payments in both histories, preserves totals, and refreshes', async () => {
    const db = await createSqlJsClient();
    await migrate(db);

    const hdfc = await createAccount(db, {
      name: 'HDFC',
      type: 'bank',
      openingBalancePaise: 200_000,
      institutionCode: 'HDFC',
      institutionName: 'HDFC Bank',
      lastFourDigits: '1111',
    });
    const sbi = await createAccount(db, {
      name: 'SBI',
      type: 'bank',
      openingBalancePaise: 50_000,
      institutionCode: 'SBI',
      institutionName: 'State Bank of India',
      lastFourDigits: '2222',
    });
    const card = await createAccount(db, {
      name: 'Axis Card',
      type: 'credit_card',
      openingBalancePaise: 0,
      creditLimitPaise: 100_000,
      institutionCode: 'AXIS',
      institutionName: 'Axis Bank',
      lastFourDigits: '3333',
    });
    const food = await createCategory(db, {
      name: 'Food',
      kind: 'expense',
      icon: 'food',
      color: '#ff9800',
    });

    await createTransaction(db, {
      type: 'expense',
      amountPaise: 30_000,
      categoryId: food.id,
      accountId: card.id,
      paymentMethod: 'credit_card',
      localDate: '2026-11-18',
    });
    const transfer = await createTransaction(db, {
      type: 'transfer',
      amountPaise: 40_000,
      accountId: hdfc.id,
      counterpartyAccountId: sbi.id,
      localDate: '2026-11-19',
    });
    const cardPayment = await createTransaction(db, {
      type: 'credit_card_payment',
      amountPaise: 10_000,
      accountId: hdfc.id,
      counterpartyAccountId: card.id,
      localDate: '2026-11-20',
    });

    const accounts = await listAccounts(db, true);
    const { accountBalances, dues } = await getAccountBalancesAndDues(db, accounts);
    const allTxs = await listTransactions(db);

    // Authoritative balances match computeAccountBalance and dues remain separate
    for (const item of accountBalances) {
      expect(item.balance).toBe(computeAccountBalance(item.account, allTxs, []));
    }
    expect(accountBalances.find((b) => b.account.id === hdfc.id)?.balance).toBe(150_000);
    expect(accountBalances.find((b) => b.account.id === sbi.id)?.balance).toBe(90_000);
    expect(dues).toBe(20_000);

    // Transfers and card payments do not affect income/expense totals
    expect(incomeExpenseTotals(allTxs)).toEqual({
      incomePaise: 0,
      expensePaise: 30_000,
      netPaise: -30_000,
    });

    // Both sides of transfer & card payment appear in respective account histories
    const hdfcHistory = await listTransactions(db, { accountId: hdfc.id });
    const sbiHistory = await listTransactions(db, { accountId: sbi.id });
    const cardHistory = await listTransactions(db, { accountId: card.id });

    expect(hdfcHistory.map((t) => t.id)).toContain(transfer.id);
    expect(hdfcHistory.map((t) => t.id)).toContain(cardPayment.id);
    expect(sbiHistory.map((t) => t.id)).toContain(transfer.id);
    expect(cardHistory.map((t) => t.id)).toContain(cardPayment.id);

    const accountMap = new Map(accounts.map((a) => [a.id, a]));
    expect(formatAccountTransactionDirection(transfer, hdfc.id, accountMap)).toEqual({
      label: 'Transfer out to SBI',
      signOverride: '-',
    });
    expect(formatAccountTransactionDirection(transfer, sbi.id, accountMap)).toEqual({
      label: 'Transfer in from HDFC',
      signOverride: '+',
    });
    expect(formatAccountTransactionDirection(cardPayment, hdfc.id, accountMap)).toEqual({
      label: 'Card payment to Axis Card',
      signOverride: '-',
    });
    expect(formatAccountTransactionDirection(cardPayment, card.id, accountMap)).toEqual({
      label: 'Card payment from HDFC',
      signOverride: '+',
    });

    // Hidden amounts respected
    expect(formatPaise(150_000, true)).toBe('₹••••');

    // Route state recognizes /account-details
    expect(getAppRouteState('/account-details').showAccountDetails).toBe(true);

    // Refresh after adding another transaction updates both balance and history
    await createTransaction(db, {
      type: 'expense',
      amountPaise: 5_000,
      categoryId: food.id,
      accountId: sbi.id,
      paymentMethod: 'upi',
      localDate: '2026-11-21',
    });
    const refreshedBalances = await getAccountBalancesAndDues(db, accounts);
    expect(refreshedBalances.accountBalances.find((b) => b.account.id === sbi.id)?.balance).toBe(
      85_000,
    );
    expect(await listTransactions(db, { accountId: sbi.id })).toHaveLength(2);
  });

  it('defaults omitted paymentMethod to credit_card on credit-card refund while preserving explicit paymentMethod validation', async () => {
    const db = await createSqlJsClient();
    await migrate(db);

    const card = await createAccount(db, {
      name: 'Axis Card',
      type: 'credit_card',
      openingBalancePaise: 0,
      creditLimitPaise: 100_000,
    });
    const food = await createCategory(db, {
      name: 'Food',
      kind: 'expense',
      icon: 'food',
      color: '#ff9800',
    });

    const cardExpense = await createTransaction(db, {
      type: 'expense',
      amountPaise: 20_000,
      categoryId: food.id,
      accountId: card.id,
      paymentMethod: 'credit_card',
      localDate: '2026-11-18',
    });

    // Omitted paymentMethod defaults to credit_card for credit_card refund
    const omittedMethodRefund = await createTransaction(db, {
      type: 'refund',
      amountPaise: 5_000,
      accountId: card.id,
      linkedTransactionId: cardExpense.id,
      localDate: '2026-11-19',
    });
    expect(omittedMethodRefund.paymentMethod).toBe('credit_card');

    // Explicit incompatible paymentMethod (e.g. upi on credit_card) is NOT overwritten and is rejected
    await expect(
      createTransaction(db, {
        type: 'refund',
        amountPaise: 5_000,
        accountId: card.id,
        paymentMethod: 'upi',
        linkedTransactionId: cardExpense.id,
        localDate: '2026-11-19',
      }),
    ).rejects.toThrow(/compatible/i);

    const accounts = await listAccounts(db, true);
    const { dues } = await getAccountBalancesAndDues(db, accounts);
    expect(dues).toBe(15_000);
    expect(incomeExpenseTotals(await listTransactions(db))).toEqual({
      incomePaise: 0,
      expensePaise: 15_000,
      netPaise: -15_000,
    });
  });
});
