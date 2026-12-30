import { beforeEach, describe, expect, it } from '@jest/globals';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import type { DbClient } from '../src/core/database/connection/adapter';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import {
  archiveAccount,
  createAccount,
  listAccounts,
} from '../src/core/database/repositories/accounts';
import {
  getOverallMonthlyBudget,
  listBudgets,
  saveMonthlyBudget,
} from '../src/core/database/repositories/budgets';
import { listCategories } from '../src/core/database/repositories/categories';
import { clearAllVaultData } from '../src/core/database/repositories/clearData';
import {
  createRecurring,
  deleteRecurring,
  listNotificationRecurring,
  listRecurring,
  recordRecurringOccurrence,
} from '../src/core/database/repositories/recurring';
import {
  getAppSettings,
  getLastUsedAccountsByPaymentMethod,
  setDefaultAccount,
  setDefaultCreditCard,
  setLastUsedAccountForPaymentMethod,
  setNotificationTime,
  setSetting,
  setSmsAutoAddTransactionsEnabled,
  setSmsDetectionEnabled,
  setThemeMode,
} from '../src/core/database/repositories/settings';
import {
  createTransaction,
  deleteTransaction,
  getAccountBalancesAndDues,
  getCategoryExpenseTotals,
  getCategoryIncomeTotals,
  getIncomeExpenseTotals,
  getPaymentMethodBreakdown,
  getTransaction,
  listTransactions,
  updateTransaction,
} from '../src/core/database/repositories/transactions';
import {
  ensureVaultKeyInitialized,
  getActiveVaultKeyMetadata,
  insertVaultCategory,
  listVaultCategories,
  listVaultItems,
  resetVaultCipherDriver,
  resetVaultSessionState,
  saveVaultItemWithFields,
  setVaultCipherDriver,
  setVaultSetting,
  unlockVault,
} from '../src/core/vault';
import { exportTransactionsCsv } from '../src/services/export/csv';
import {
  formatAccountSubtitle,
  formatAccountTransactionDirection,
  groupActiveAccountsForHome,
} from '../src/features/home/services/accountOverview';
import {
  getLoanLatestActivityMs,
  sortLoansByLatestActivity,
  visibleLoanHistory,
} from '../src/features/loans/services/loanHistory';
import {
  transactionFormOptionsFromFields,
  validateAdditionalLoanAmountForm,
  validateLoanSettlementForm,
  validateRepaymentForm,
  validateTransactionForm,
} from '../src/features/transactions/validation/formValidation';
import { formatPaise, formatPaiseCompact } from '../src/shared/utils/format';
import {
  addPaise,
  assertPaise,
  paiseToRupeeInput,
  parseRupeeInput,
  subtractPaise,
} from '../src/shared/utils/money';
import {
  ValidationError,
  assertCanDeleteTransaction,
  isAccountCompatibleWithPaymentMethod,
  requireLocalDate,
  requireNotFutureTransactionDate,
  requirePositivePaise,
  validateTransactionInput,
} from '../src/shared/utils/validation';
import type {
  Account,
  LedgerTransaction,
  Loan,
  LoanActivity,
  LoanRepayment,
} from '../src/shared/types/domain';
import { softwareResetVault, softwareVaultDriver } from './mocks/softwareVaultCipher';

describe('Financial integrity invariants & transaction repository', () => {
  let db: DbClient;
  let cashId: string;
  let bankAId: string;
  let bankBId: string;
  let cardId: string;
  let expenseCatId: string;
  let expenseCat2Id: string;
  let incomeCatId: string;

  beforeEach(async () => {
    db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);

    const accounts = await listAccounts(db);
    cashId = accounts.find((a) => a.type === 'cash')!.id;
    bankAId = (
      await createAccount(db, {
        name: 'HDFC Savings',
        type: 'bank',
        openingBalancePaise: 100000,
        institutionCode: 'HDFC',
        institutionName: 'HDFC Bank',
        lastFourDigits: '1234',
      })
    ).id;
    bankBId = (
      await createAccount(db, {
        name: 'ICICI Salary',
        type: 'bank',
        openingBalancePaise: 50000,
        institutionCode: 'ICICI',
        institutionName: 'ICICI Bank',
        lastFourDigits: '5678',
      })
    ).id;
    cardId = (
      await createAccount(db, {
        name: 'Pixel Play Card',
        type: 'credit_card',
        openingBalancePaise: 0,
        creditLimitPaise: 5000000,
        institutionCode: 'HDFC',
        institutionName: 'HDFC Bank',
        lastFourDigits: '9999',
      })
    ).id;

    const expenseCats = await listCategories(db, 'expense');
    expenseCatId = expenseCats[0]!.id;
    expenseCat2Id = expenseCats[1]!.id;
    const incomeCats = await listCategories(db, 'income');
    incomeCatId = incomeCats[0]!.id;
  });

  it('maintains balance invariants across income, expense, refund, transfer, and credit card payment', async () => {
    await createTransaction(db, {
      type: 'income',
      amountPaise: 200000,
      categoryId: incomeCatId,
      accountId: bankAId,
      paymentMethod: 'bank_transfer',
      localDate: '2026-12-01',
    });
    const expense = await createTransaction(db, {
      type: 'expense',
      amountPaise: 40000,
      categoryId: expenseCatId,
      accountId: bankAId,
      paymentMethod: 'upi',
      localDate: '2026-12-02',
    });
    await createTransaction(db, {
      type: 'refund',
      amountPaise: 10000,
      accountId: bankAId,
      paymentMethod: 'upi',
      localDate: '2026-12-03',
      linkedTransactionId: expense.id,
    });
    await createTransaction(db, {
      type: 'transfer',
      amountPaise: 30000,
      accountId: bankAId,
      counterpartyAccountId: bankBId,
      localDate: '2026-12-04',
    });
    await createTransaction(db, {
      type: 'expense',
      amountPaise: 25000,
      categoryId: expenseCat2Id,
      accountId: cardId,
      paymentMethod: 'credit_card',
      localDate: '2026-12-05',
    });
    await createTransaction(db, {
      type: 'credit_card_payment',
      amountPaise: 15000,
      accountId: bankAId,
      counterpartyAccountId: cardId,
      localDate: '2026-12-06',
    });
    await createTransaction(db, {
      type: 'expense',
      amountPaise: 5000,
      categoryId: expenseCatId,
      accountId: cashId,
      paymentMethod: 'cash',
      localDate: '2026-12-07',
    });

    const totals = await getIncomeExpenseTotals(db, '2026-12-01', '2026-12-31');
    // Transfers and credit card payments must NEVER count as income or expense
    expect(totals.incomePaise).toBe(200000);
    // Expense = 40000 - 10000 (refund) + 25000 (card) + 5000 (cash) = 60000
    expect(totals.expensePaise).toBe(60000);
    expect(totals.netPaise).toBe(140000);

    const accounts = await listAccounts(db, true);
    const { accountBalances, dues } = await getAccountBalancesAndDues(db, accounts);
    const byId = new Map(accountBalances.map((b) => [b.account.id, b.balance]));

    // bankA: 100000 + 200000 - 40000 + 10000 - 30000 - 15000 = 225000
    expect(byId.get(bankAId)).toBe(225000);
    // bankB: 50000 + 30000 = 80000
    expect(byId.get(bankBId)).toBe(80000);
    // card dues: 25000 - 15000 = 10000
    expect(byId.get(cardId)).toBe(10000);
    expect(dues).toBe(10000);
    // cash: 0 - 5000 = -5000
    expect(byId.get(cashId)).toBe(-5000);
  });

  it('aggregates category totals and payment method breakdown excluding transfers', async () => {
    await createTransaction(db, {
      type: 'income',
      amountPaise: 500000,
      categoryId: incomeCatId,
      accountId: bankAId,
      paymentMethod: 'bank_transfer',
      localDate: '2026-12-01',
    });
    const exp1 = await createTransaction(db, {
      type: 'expense',
      amountPaise: 20000,
      categoryId: expenseCatId,
      accountId: bankAId,
      paymentMethod: 'upi',
      localDate: '2026-12-02',
    });
    await createTransaction(db, {
      type: 'refund',
      amountPaise: 5000,
      accountId: bankAId,
      paymentMethod: 'upi',
      localDate: '2026-12-03',
      linkedTransactionId: exp1.id,
    });
    await createTransaction(db, {
      type: 'expense',
      amountPaise: 12000,
      categoryId: expenseCat2Id,
      accountId: cardId,
      paymentMethod: 'credit_card',
      localDate: '2026-12-04',
    });
    await createTransaction(db, {
      type: 'transfer',
      amountPaise: 9900,
      accountId: bankAId,
      counterpartyAccountId: bankBId,
      localDate: '2026-12-05',
    });

    const catExpenses = await getCategoryExpenseTotals(db, '2026-12-01', '2026-12-31');
    expect(catExpenses.get(expenseCatId)).toBe(15000);
    expect(catExpenses.get(expenseCat2Id)).toBe(12000);

    const catIncome = await getCategoryIncomeTotals(db, '2026-12-01', '2026-12-31');
    expect(catIncome.get(incomeCatId)).toBe(500000);

    const methods = await getPaymentMethodBreakdown(db, '2026-12-01', '2026-12-31');
    expect(methods.get('upi')).toBe(15000);
    expect(methods.get('credit_card')).toBe(12000);
  });

  it('rejects invalid updates and propagates expense category changes to linked refunds', async () => {
    const exp = await createTransaction(db, {
      type: 'expense',
      amountPaise: 30000,
      categoryId: expenseCatId,
      accountId: bankAId,
      paymentMethod: 'upi',
      localDate: '2026-12-01',
    });
    const refund = await createTransaction(db, {
      type: 'refund',
      amountPaise: 10000,
      accountId: bankAId,
      paymentMethod: 'upi',
      localDate: '2026-12-02',
      linkedTransactionId: exp.id,
    });

    // Cannot reduce expense below refunded amount
    await expect(
      updateTransaction(db, exp.id, {
        type: 'expense',
        amountPaise: 5000,
        categoryId: expenseCatId,
        accountId: bankAId,
        paymentMethod: 'upi',
        localDate: '2026-12-01',
      }),
    ).rejects.toThrow('below its refunded amount');

    // Cannot change transaction type
    await expect(
      updateTransaction(db, exp.id, {
        type: 'income',
        amountPaise: 30000,
        categoryId: incomeCatId,
        accountId: bankAId,
        paymentMethod: 'upi',
        localDate: '2026-12-01',
      }),
    ).rejects.toThrow('type cannot be changed');

    // Cannot delete expense with linked refund
    await expect(deleteTransaction(db, exp.id)).rejects.toThrow('Delete related refunds');

    // Updating expense category propagates to linked refund
    await updateTransaction(db, exp.id, {
      type: 'expense',
      amountPaise: 30000,
      categoryId: expenseCat2Id,
      accountId: bankAId,
      paymentMethod: 'upi',
      localDate: '2026-12-01',
    });
    const updatedRefund = await getTransaction(db, refund.id);
    expect(updatedRefund?.categoryId).toBe(expenseCat2Id);

    // Deleting refund unblocks expense deletion
    await deleteTransaction(db, refund.id);
    await deleteTransaction(db, exp.id);
    expect(await getTransaction(db, exp.id)).toBeUndefined();
  });

  it('rejects future date filters and supports kind/search/pagination/sort filters', async () => {
    await expect(listTransactions(db, { startDate: '2099-01-01' })).rejects.toThrow(
      ValidationError,
    );
    await expect(listTransactions(db, { endDate: '2099-01-01' })).rejects.toThrow(ValidationError);

    await createTransaction(db, {
      type: 'expense',
      amountPaise: 1000,
      categoryId: expenseCatId,
      accountId: bankAId,
      paymentMethod: 'upi',
      localDate: '2026-12-01',
      merchant: 'Alpha Coffee',
    });
    await createTransaction(db, {
      type: 'expense',
      amountPaise: 2000,
      categoryId: expenseCatId,
      accountId: cardId,
      paymentMethod: 'credit_card',
      localDate: '2026-12-02',
      merchant: 'Beta Books',
    });
    await createTransaction(db, {
      type: 'income',
      amountPaise: 5000,
      categoryId: incomeCatId,
      accountId: bankAId,
      paymentMethod: 'bank_transfer',
      localDate: '2026-12-03',
    });

    const cardDues = await listTransactions(db, {
      kind: 'credit_card_dues',
      creditCardAccountIds: [cardId],
    });
    expect(cardDues).toHaveLength(1);
    expect(cardDues[0]?.merchant).toBe('Beta Books');

    const emptyCardDues = await listTransactions(db, {
      kind: 'credit_card_dues',
      creditCardAccountIds: [],
    });
    expect(emptyCardDues).toHaveLength(0);

    const search = await listTransactions(db, { search: 'alpha', sort: 'oldest' });
    expect(search).toHaveLength(1);

    const paged = await listTransactions(db, {
      kind: 'expense',
      sort: 'oldest',
      limit: 1,
      offset: 1,
    });
    expect(paged).toHaveLength(1);
    expect(paged[0]?.merchant).toBe('Beta Books');
  });

  it('rejects missing/incompatible/archived accounts without mutating ledger state', async () => {
    const archivedBank = await createAccount(db, {
      name: 'Old Bank',
      type: 'bank',
      openingBalancePaise: 0,
    });
    await archiveAccount(db, archivedBank.id, true);

    await expect(
      createTransaction(db, {
        type: 'income',
        amountPaise: 1000,
        categoryId: incomeCatId,
        accountId: cardId,
        paymentMethod: 'credit_card',
        localDate: '2026-12-01',
      }),
    ).rejects.toThrow('Income cannot be deposited to a credit card');

    await expect(
      createTransaction(db, {
        type: 'expense',
        amountPaise: 1000,
        categoryId: expenseCatId,
        accountId: cashId,
        paymentMethod: 'upi',
        localDate: '2026-12-01',
      }),
    ).rejects.toThrow('not compatible');

    await expect(
      createTransaction(db, {
        type: 'expense',
        amountPaise: 1000,
        categoryId: expenseCatId,
        accountId: archivedBank.id,
        paymentMethod: 'upi',
        localDate: '2026-12-01',
      }),
    ).rejects.toThrow('active account');

    expect(await listTransactions(db)).toHaveLength(0);
  });
});

describe('Budgets, recurring transactions, settings, and Vault clear isolation', () => {
  let db: DbClient;
  let bankId: string;
  let cardId: string;
  let cashId: string;
  let expenseCatId: string;
  let incomeCatId: string;

  beforeEach(async () => {
    db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    softwareResetVault();
    resetVaultCipherDriver();
    setVaultCipherDriver(softwareVaultDriver);
    resetVaultSessionState('not_initialized');

    const accounts = await listAccounts(db);
    cashId = accounts.find((a) => a.type === 'cash')!.id;
    bankId = (await createAccount(db, { name: 'Main Bank', type: 'bank', openingBalancePaise: 0 }))
      .id;
    cardId = (
      await createAccount(db, { name: 'Main Card', type: 'credit_card', openingBalancePaise: 0 })
    ).id;
    expenseCatId = (await listCategories(db, 'expense'))[0]!.id;
    incomeCatId = (await listCategories(db, 'income'))[0]!.id;
  });

  it('budgets: validates inputs, handles corrupt stored values, upserts and deletes budgets', async () => {
    await setSetting(db, 'overall_monthly_budget_2026-12', 'not-a-number');
    expect(await getOverallMonthlyBudget(db, '2026-12')).toBe(0);

    await expect(
      saveMonthlyBudget(db, { yearMonth: '2026-12', overallAmountPaise: -1, categoryBudgets: [] }),
    ).rejects.toThrow('non-negative');

    await saveMonthlyBudget(db, {
      yearMonth: '2026-12',
      overallAmountPaise: 500000,
      categoryBudgets: [{ categoryId: expenseCatId, amountPaise: 100000 }],
    });
    expect(await getOverallMonthlyBudget(db, '2026-12')).toBe(500000);
    expect(await listBudgets(db, '2026-12')).toHaveLength(1);

    await saveMonthlyBudget(db, {
      yearMonth: '2026-12',
      overallAmountPaise: null,
      categoryBudgets: [{ categoryId: expenseCatId, amountPaise: null }],
    });
    expect(await getOverallMonthlyBudget(db, '2026-12')).toBe(0);
    expect(await listBudgets(db, '2026-12')).toHaveLength(0);
  });

  it('recurring: creates, lists, enforces due/active guards, advances dates, and deletes', async () => {
    const recDaily = await createRecurring(db, {
      type: 'expense',
      amountPaise: 5000,
      categoryId: expenseCatId,
      accountId: bankId,
      paymentMethod: 'upi',
      frequency: 'daily',
      nextDueDate: '2026-12-01',
      notes: 'Coffee pass',
    });
    const recWeekly = await createRecurring(db, {
      type: 'expense',
      amountPaise: 10000,
      categoryId: expenseCatId,
      accountId: bankId,
      paymentMethod: 'upi',
      frequency: 'weekly',
      nextDueDate: '2026-12-10',
      notes: null,
    });
    const recMonthly = await createRecurring(db, {
      type: 'income',
      amountPaise: 50000,
      categoryId: incomeCatId,
      accountId: bankId,
      paymentMethod: 'bank_transfer',
      frequency: 'monthly',
      nextDueDate: '2026-12-01',
      notes: 'Rent',
    });
    const recYearly = await createRecurring(db, {
      type: 'expense',
      amountPaise: 99900,
      categoryId: expenseCatId,
      accountId: bankId,
      paymentMethod: 'upi',
      frequency: 'yearly',
      nextDueDate: '2026-12-01',
      notes: 'Domain',
    });

    expect(await listRecurring(db)).toHaveLength(4);
    expect(await listNotificationRecurring(db)).toHaveLength(4);

    await expect(recordRecurringOccurrence(db, recWeekly.id, '2026-12-05')).rejects.toThrow(
      'not due yet',
    );
    await recordRecurringOccurrence(db, recDaily.id, '2026-12-01');
    await recordRecurringOccurrence(db, recMonthly.id, '2026-12-01');
    await recordRecurringOccurrence(db, recYearly.id, '2026-12-01');

    const after = await listRecurring(db);
    expect(after.find((r) => r.id === recDaily.id)?.nextDueDate).toBe('2026-12-02');
    expect(after.find((r) => r.id === recMonthly.id)?.nextDueDate).toBe('2027-01-01');
    expect(after.find((r) => r.id === recYearly.id)?.nextDueDate).toBe('2027-12-01');

    await deleteRecurring(db, recWeekly.id);
    await expect(recordRecurringOccurrence(db, recWeekly.id, '2026-12-20')).rejects.toThrow(
      'no longer active',
    );
  });

  it('settings: validates defaults, notification time, SMS auto-add gating, and last-used cleanup', async () => {
    await setSetting(db, 'theme_mode', 'neon-pink');
    expect((await getAppSettings(db)).themeMode).toBe('system');
    await setThemeMode(db, 'dark');
    expect((await getAppSettings(db)).themeMode).toBe('dark');

    await expect(setNotificationTime(db, '25:99')).rejects.toThrow('HH:mm');
    await setNotificationTime(db, '08:30');
    expect((await getAppSettings(db)).notificationTime).toBe('08:30');

    // Auto-add stays disabled when SMS detection is disabled
    await setSmsAutoAddTransactionsEnabled(db, true);
    expect((await getAppSettings(db)).smsAutoAddTransactionsEnabled).toBe(false);
    await setSmsDetectionEnabled(db, true);
    await setSmsAutoAddTransactionsEnabled(db, true);
    expect((await getAppSettings(db)).smsAutoAddTransactionsEnabled).toBe(true);
    await setSmsDetectionEnabled(db, false);
    expect((await getAppSettings(db)).smsAutoAddTransactionsEnabled).toBe(false);

    // Default account / card validation
    await expect(setDefaultAccount(db, '')).rejects.toThrow('required');
    await expect(setDefaultAccount(db, 'missing')).rejects.toThrow('does not exist');
    await expect(setDefaultAccount(db, cardId)).rejects.toThrow('cash or bank');
    await expect(setDefaultCreditCard(db, bankId)).rejects.toThrow('active credit card');

    await setDefaultAccount(db, bankId);
    await setDefaultCreditCard(db, cardId);
    await setLastUsedAccountForPaymentMethod(db, 'upi', bankId);
    await setLastUsedAccountForPaymentMethod(db, 'cash', cashId);
    await expect(setLastUsedAccountForPaymentMethod(db, 'upi', cardId)).rejects.toThrow(
      'not compatible',
    );

    const lastUsed = await getLastUsedAccountsByPaymentMethod(db);
    expect(lastUsed.upi).toBe(bankId);
    expect(lastUsed.cash).toBe(cashId);

    // Cannot archive the active default account
    await expect(archiveAccount(db, bankId, true)).rejects.toThrow(
      'Default account cannot be archived',
    );
    // Switching default away allows archiving, which clears remembered lookup
    await setDefaultAccount(db, cashId);
    await archiveAccount(db, bankId, true);
    expect((await getLastUsedAccountsByPaymentMethod(db)).upi).toBeNull();
  });

  it('clearAllVaultData removes Vault user data while preserving finance data, app_settings, and key metadata', async () => {
    await createTransaction(db, {
      type: 'expense',
      amountPaise: 12345,
      categoryId: expenseCatId,
      accountId: bankId,
      paymentMethod: 'upi',
      localDate: '2026-12-01',
    });
    await setSetting(db, 'custom_pref', 'keep-me');
    await ensureVaultKeyInitialized(db);
    await unlockVault(db);
    const cat = await insertVaultCategory(db, 'Custom Secrets');
    await saveVaultItemWithFields(
      db,
      { type: 'PASSWORD', title: 'Email Login', categoryId: cat.id },
      { username: 'a@b.com', password: 'secret' },
    );
    await setVaultSetting(db, 'vault_note', 'abc');
    const keyBefore = await getActiveVaultKeyMetadata(db);

    await clearAllVaultData(db);

    expect(await listVaultItems(db)).toHaveLength(0);
    expect(await listTransactions(db)).toHaveLength(1);
    const pref = await db.get<{ value: string }>('SELECT value FROM app_settings WHERE key = ?', [
      'custom_pref',
    ]);
    expect(pref?.value).toBe('keep-me');
    expect((await getActiveVaultKeyMetadata(db))?.version).toBe(keyBefore?.version);
    // Default categories re-seeded, custom category gone
    expect((await listVaultCategories(db)).some((c) => c.name === 'Custom Secrets')).toBe(false);
  });
});

describe('CSV export, money, formatting, validation, overview, loanHistory, and formValidation', () => {
  it('exports RFC-4180 escaped CSV including empty state and quoted merchant/notes', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);

    const emptyCsv = await exportTransactionsCsv(db);
    expect(emptyCsv.trim().split('\r\n')).toHaveLength(1);

    const bank = await createAccount(db, {
      name: 'Bank, Main',
      type: 'bank',
      openingBalancePaise: 0,
    });
    const cat = (await listCategories(db, 'expense'))[0]!;
    await createTransaction(db, {
      type: 'expense',
      amountPaise: 12550,
      categoryId: cat.id,
      accountId: bank.id,
      paymentMethod: 'upi',
      localDate: '2026-12-01',
      merchant: 'Cafe "Roast"',
      note: 'line1\nline2',
    });

    const csv = await exportTransactionsCsv(db);
    expect(csv).toContain('"Bank, Main"');
    expect(csv).toContain('"Cafe ""Roast"""');
    expect(csv).toContain('"line1\nline2"');
    expect(csv).toContain('125.50');
  });

  it('money & format helpers handle precision, bounds, hiding, and compact notation', () => {
    expect(addPaise(100, 250, -50)).toBe(300);
    expect(subtractPaise(500, 125)).toBe(375);
    expect(() => assertPaise(1.5)).toThrow();
    expect(parseRupeeInput('1,234.5')).toBe(123450);
    expect(parseRupeeInput('0', true)).toBe(0);
    expect(() => parseRupeeInput('0')).toThrow();
    expect(() => parseRupeeInput('12.345')).toThrow();
    expect(paiseToRupeeInput(-12505)).toBe('-125.05');

    expect(formatPaise(123456, true)).toBe('₹••••');
    expect(formatPaise(123456)).toBe('₹1,234.56');
    expect(formatPaise(-10000)).toBe('-₹100');
    expect(formatPaiseCompact(99900, true)).toBe('₹••••');
    expect(formatPaiseCompact(15000000)).toBe('₹1.5L');
    expect(formatPaiseCompact(2500000000)).toBe('₹2.5Cr');
    expect(formatPaiseCompact(5000)).toBe('₹50');
  });

  it('validation helpers reject invalid amounts, dates, payment methods, and deletions', () => {
    expect(() => requirePositivePaise(0)).toThrow(ValidationError);
    expect(() => requireLocalDate('2026-13-45')).toThrow(ValidationError);
    expect(() => requireNotFutureTransactionDate('expense', '2026-12-10', '2026-12-01')).toThrow(
      ValidationError,
    );
    expect(isAccountCompatibleWithPaymentMethod('credit_card', 'upi', 'income')).toBe(false);
    expect(isAccountCompatibleWithPaymentMethod('bank', 'other', 'expense')).toBe(true);

    const bank: Account = {
      id: 'b1',
      name: 'Bank',
      type: 'bank',
      openingBalancePaise: 0,
      creditLimitPaise: null,
      billingCycleClosingDay: null,
      paymentDueDay: null,
      advanceReminderEnabled: false,
      reminderDaysBefore: 0,
      dueDateReminderEnabled: false,
      institutionCode: null,
      institutionName: null,
      lastFourDigits: null,
      isArchived: false,
      createdAt: '',
      updatedAt: '',
    };
    const card: Account = { ...bank, id: 'c1', name: 'Card', type: 'credit_card' };

    expect(() =>
      validateTransactionInput({
        type: 'transfer',
        amountPaise: 100,
        categoryId: null,
        accountId: 'b1',
        counterpartyAccountId: 'b1',
        paymentMethod: null,
        localDate: '2026-12-01',
        loanId: null,
        linkedTransactionId: null,
        accounts: [bank, card],
      }),
    ).toThrow('different');

    expect(() =>
      validateTransactionInput({
        type: 'credit_card_payment',
        amountPaise: 100,
        categoryId: null,
        accountId: 'b1',
        counterpartyAccountId: 'b1',
        paymentMethod: null,
        localDate: '2026-12-01',
        loanId: null,
        linkedTransactionId: null,
        accounts: [bank, card],
      }),
    ).toThrow('credit card being paid');

    const loanTx: LedgerTransaction = {
      id: 't1',
      type: 'loan_given',
      amountPaise: 1000,
      categoryId: null,
      accountId: 'b1',
      counterpartyAccountId: null,
      paymentMethod: null,
      localDate: '2026-12-01',
      localTime: null,
      note: null,
      merchant: null,
      loanId: 'l1',
      linkedTransactionId: null,
      createdAt: '',
      updatedAt: '',
    };
    const loan: Loan = {
      id: 'l1',
      direction: 'lent',
      personName: 'Sam',
      principalPaise: 1000,
      accountId: 'b1',
      localDate: '2026-12-01',
      dueDate: null,
      notes: null,
      isSettled: false,
      createdAt: '',
      updatedAt: '',
    };
    expect(() =>
      assertCanDeleteTransaction(loanTx, [{ ...loanTx, id: 't2', type: 'loan_repayment' }], [loan]),
    ).toThrow('Delete loan repayments');
  });

  it('accountOverview, loanHistory, and formValidation cover edge branches', () => {
    const bank: Account = {
      id: 'b1',
      name: 'HDFC',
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
      lastFourDigits: '0662',
      isArchived: false,
      createdAt: '',
      updatedAt: '',
    };
    const cash: Account = {
      ...bank,
      id: 'cash1',
      name: 'Wallet',
      type: 'cash',
      institutionName: null,
      lastFourDigits: null,
    };
    const card: Account = {
      ...bank,
      id: 'c1',
      name: 'Pixel',
      type: 'credit_card',
      institutionName: null,
      lastFourDigits: null,
    };
    const grouped = groupActiveAccountsForHome([
      { account: bank, balance: 1000 },
      { account: cash, balance: 200 },
      { account: card, balance: -50 },
      { account: { ...bank, id: 'arch', isArchived: true }, balance: 999 },
    ]);
    expect(grouped.bankAccounts).toHaveLength(1);
    expect(grouped.cashAccounts).toHaveLength(1);
    expect(grouped.creditCardAccounts[0]?.outstandingDue).toBe(0);
    expect(formatAccountSubtitle(bank)).toBe('HDFC Bank · •••• 0662');
    expect(formatAccountSubtitle(cash)).toBe('Cash');
    expect(formatAccountSubtitle(card)).toBe('Credit card');

    const transferTx: LedgerTransaction = {
      id: 'tx1',
      type: 'transfer',
      amountPaise: 100,
      categoryId: null,
      accountId: 'b1',
      counterpartyAccountId: 'cash1',
      paymentMethod: null,
      localDate: '2026-12-01',
      localTime: null,
      note: null,
      merchant: null,
      loanId: null,
      linkedTransactionId: null,
      createdAt: '',
      updatedAt: '',
    };
    const accMap = new Map<string, Account>([
      ['b1', bank],
      ['cash1', cash],
    ]);
    expect(formatAccountTransactionDirection(transferTx, 'b1', accMap)).toEqual({
      label: 'Transfer out to Wallet',
      signOverride: '-',
    });
    expect(formatAccountTransactionDirection(transferTx, 'cash1', accMap)).toEqual({
      label: 'Transfer in from HDFC',
      signOverride: '+',
    });

    // loanHistory sorting and truncation
    const baseLoan: Loan = {
      id: 'l1',
      direction: 'lent',
      personName: 'A',
      principalPaise: 100,
      accountId: 'b1',
      localDate: '2026-12-01',
      dueDate: null,
      notes: null,
      isSettled: false,
      createdAt: '2026-12-01T10:00:00Z',
      updatedAt: '2026-12-01T10:00:00Z',
    };
    const loan2: Loan = {
      ...baseLoan,
      id: 'l2',
      createdAt: '2026-12-01T11:00:00Z',
      updatedAt: '2026-12-01T11:00:00Z',
    };
    const rep: LoanRepayment = {
      id: 'r1',
      loanId: 'l1',
      amountPaise: 50,
      accountId: 'b1',
      localDate: '2026-12-02',
      note: null,
      transactionId: null,
      createdAt: '2026-12-02T12:00:00Z',
    };
    const act: LoanActivity = {
      id: 'a1',
      loanId: 'l2',
      kind: 'additional_amount',
      amountPaise: 20,
      accountId: 'b1',
      localDate: '2026-12-03',
      note: null,
      createdAt: '2026-12-03T12:00:00Z',
    };
    expect(visibleLoanHistory([1, 2, 3], false)).toEqual([1, 2]);
    expect(visibleLoanHistory([1, 2, 3], true)).toEqual([1, 2, 3]);
    expect(getLoanLatestActivityMs(baseLoan, [rep], [act])).toBe(
      Date.parse('2026-12-02T12:00:00Z'),
    );
    expect(sortLoansByLatestActivity([baseLoan, loan2], [rep], [act]).map((l) => l.id)).toEqual([
      'l2',
      'l1',
    ]);

    // formValidation
    const options = transactionFormOptionsFromFields([
      {
        key: 'accountId',
        options: [
          { value: 'b1', type: 'bank' },
          { value: 'c1', type: 'credit_card' },
        ],
      },
      { key: 'categoryId', options: [{ value: 'cat1', type: 'expense' }] },
      { key: 'linkedTransactionId', options: [{ value: 'orig1' }] },
      { key: 'paymentMethod', options: [{ value: 'upi' }, { value: 'credit_card' }] },
    ]);
    expect(
      validateTransactionForm(
        {
          type: 'expense',
          amount: '100',
          localDate: '2026-12-01',
          accountId: 'b1',
          categoryId: 'cat1',
          paymentMethod: 'upi',
        },
        options,
        '2026-12-10',
      ),
    ).toBeNull();
    expect(
      validateTransactionForm(
        {
          type: 'income',
          amount: '100',
          localDate: '2026-12-01',
          accountId: 'c1',
          categoryId: 'cat1',
          paymentMethod: 'credit_card',
        },
        options,
        '2026-12-10',
      ),
    ).not.toBeNull();
    expect(
      validateRepaymentForm(
        { amount: '500', accountId: 'b1', localDate: '2026-12-01' },
        ['b1'],
        10000,
        '2026-12-10',
      ),
    ).toContain('cannot exceed');
    expect(
      validateAdditionalLoanAmountForm(
        { amount: 'bad', accountId: 'b1', localDate: '2026-12-01' },
        ['b1'],
        '2026-12-10',
      ),
    ).not.toBeNull();
    expect(
      validateLoanSettlementForm(
        { accountId: 'missing', localDate: '2026-12-01' },
        ['b1'],
        '2026-12-10',
      ),
    ).toContain('active cash or bank');
  });
});
