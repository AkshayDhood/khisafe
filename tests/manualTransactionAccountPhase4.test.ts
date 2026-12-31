import { describe, expect, it, jest } from '@jest/globals';
import * as expoClient from '../src/core/database/connection/expoClient';
import { onDataChanged } from '../src/core/database/initialization/notify';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import { useKhisafeSnapshot } from '../src/features/home/hooks/useKhisafeSnapshot';
import { createHookHarness } from './setup/hookTestRunner';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import { archiveAccount, createAccount } from '../src/core/database/repositories/accounts';
import { createCategory } from '../src/core/database/repositories/categories';
import {
  getAppSettings,
  getLastUsedAccountsByPaymentMethod,
  setDefaultAccount,
  setLastUsedAccountForPaymentMethod,
} from '../src/core/database/repositories/settings';
import {
  createTransaction,
  getTransaction,
  updateTransaction,
} from '../src/core/database/repositories/transactions';
import {
  getRecurringTransactionDefaults,
  getTransactionDefaults,
  resolveAccountForPaymentMethod,
} from '../src/features/transactions/utils/transactionDefaults';
import { validateTransactionForm } from '../src/features/transactions/validation/formValidation';
import type { Account, Category } from '../src/shared/types/domain';
import { PAYMENT_OPTIONS } from '../src/shared/utils/constants';
import {
  ValidationError,
  isAccountCompatibleWithPaymentMethod,
} from '../src/shared/utils/validation';

jest.mock('react-native', () => ({
  AppState: {
    addEventListener: jest.fn(() => ({ remove: jest.fn() })),
  },
  Platform: {
    OS: 'android',
  },
  PermissionsAndroid: {
    PERMISSIONS: {
      RECEIVE_SMS: 'android.permission.RECEIVE_SMS',
      READ_SMS: 'android.permission.READ_SMS',
    },
    check: jest.fn(async () => false),
  },
  NativeModules: {},
}));

function makeAccount(id: string, type: Account['type'], isArchived = false): Account {
  return {
    id,
    name: id,
    type,
    openingBalancePaise: 0,
    creditLimitPaise: type === 'credit_card' ? 100_000 : null,
    isArchived,
    institutionCode: null,
    institutionName: null,
    lastFourDigits: null,
    billingCycleClosingDay: null,
    paymentDueDay: null,
    advanceReminderEnabled: false,
    reminderDaysBefore: 3,
    dueDateReminderEnabled: false,
    createdAt: '',
    updatedAt: '',
  };
}

describe('Phase 4: Manual Transaction Account Behavior', () => {
  const cash = makeAccount('cash-1', 'cash');
  const bank = makeAccount('bank-1', 'bank');
  const bank2 = makeAccount('bank-2', 'bank');
  const card = makeAccount('card-1', 'credit_card');
  const allAccounts = [cash, bank, bank2, card];

  it('1-5. enforces payment-method account compatibility rules', () => {
    // Cash -> cash only
    expect(isAccountCompatibleWithPaymentMethod('cash', 'cash', 'expense')).toBe(true);
    expect(isAccountCompatibleWithPaymentMethod('bank', 'cash', 'expense')).toBe(false);
    expect(isAccountCompatibleWithPaymentMethod('credit_card', 'cash', 'expense')).toBe(false);

    // UPI -> bank only
    expect(isAccountCompatibleWithPaymentMethod('bank', 'upi', 'expense')).toBe(true);
    expect(isAccountCompatibleWithPaymentMethod('cash', 'upi', 'expense')).toBe(false);
    expect(isAccountCompatibleWithPaymentMethod('credit_card', 'upi', 'expense')).toBe(false);

    // Debit Card -> bank only
    expect(isAccountCompatibleWithPaymentMethod('bank', 'debit_card', 'expense')).toBe(true);
    expect(isAccountCompatibleWithPaymentMethod('cash', 'debit_card', 'expense')).toBe(false);
    expect(isAccountCompatibleWithPaymentMethod('credit_card', 'debit_card', 'expense')).toBe(
      false,
    );

    // Credit Card -> credit_card only (and never for income)
    expect(isAccountCompatibleWithPaymentMethod('credit_card', 'credit_card', 'expense')).toBe(
      true,
    );
    expect(isAccountCompatibleWithPaymentMethod('credit_card', 'credit_card', 'refund')).toBe(true);
    expect(isAccountCompatibleWithPaymentMethod('credit_card', 'credit_card', 'income')).toBe(
      false,
    );
    expect(isAccountCompatibleWithPaymentMethod('bank', 'credit_card', 'expense')).toBe(false);

    // Bank Transfer -> bank only
    expect(isAccountCompatibleWithPaymentMethod('bank', 'bank_transfer', 'expense')).toBe(true);
    expect(isAccountCompatibleWithPaymentMethod('cash', 'bank_transfer', 'expense')).toBe(false);
    expect(isAccountCompatibleWithPaymentMethod('credit_card', 'bank_transfer', 'expense')).toBe(
      false,
    );

    // Form validation also rejects incompatible pairs
    const formError = validateTransactionForm(
      {
        type: 'expense',
        amount: '100',
        categoryId: 'cat-1',
        accountId: cash.id,
        paymentMethod: 'upi',
        localDate: '20 Nov 2026',
      },
      {
        accounts: allAccounts.map((a) => ({ value: a.id, type: a.type })),
        categories: [{ value: 'cat-1', type: 'expense' }],
        refundableTransactionIds: [],
        paymentMethods: PAYMENT_OPTIONS.map((p) => p.value),
      },
      '2026-11-26',
    );
    expect(formError).toMatch(/compatible/i);
  });

  it('6. last-used compatible account takes priority over shared default', () => {
    const resolved = resolveAccountForPaymentMethod({
      accounts: allAccounts,
      transactionType: 'expense',
      paymentMethod: 'upi',
      defaultAccountId: bank.id,
      lastUsedAccountsByPaymentMethod: { upi: bank2.id },
    });
    expect(resolved).toBe(bank2.id);
  });

  it('7. archived or incompatible last-used account falls back to compatible shared default', () => {
    const archivedBank = makeAccount('bank-arch', 'bank', true);
    expect(
      resolveAccountForPaymentMethod({
        accounts: [cash, bank, archivedBank, card],
        transactionType: 'expense',
        paymentMethod: 'upi',
        defaultAccountId: bank.id,
        lastUsedAccountsByPaymentMethod: { upi: archivedBank.id },
      }),
    ).toBe(bank.id);

    expect(
      resolveAccountForPaymentMethod({
        accounts: allAccounts,
        transactionType: 'expense',
        paymentMethod: 'upi',
        defaultAccountId: bank.id,
        lastUsedAccountsByPaymentMethod: { upi: cash.id },
      }),
    ).toBe(bank.id);
  });

  it('8-9. incompatible shared default is not selected and no compatible account leaves selection empty', () => {
    expect(
      resolveAccountForPaymentMethod({
        accounts: allAccounts,
        transactionType: 'expense',
        paymentMethod: 'cash',
        defaultAccountId: bank.id,
      }),
    ).toBe('');

    expect(
      resolveAccountForPaymentMethod({
        accounts: [cash],
        transactionType: 'expense',
        paymentMethod: 'upi',
        defaultAccountId: null,
      }),
    ).toBe('');
  });

  it('10. changing payment method resolves to a compatible account using priority', () => {
    const defaults = getTransactionDefaults({
      transactions: [],
      categories: [
        {
          id: 'cat-1',
          name: 'Food',
          kind: 'expense',
          icon: 'food',
          color: '#000',
          isArchived: false,
          sortOrder: 0,
          createdAt: '',
          updatedAt: '',
        } satisfies Category,
      ],
      accounts: allAccounts,
      defaultAccountId: bank.id,
      lastUsedAccountsByPaymentMethod: {
        cash: cash.id,
        credit_card: card.id,
        bank_transfer: bank2.id,
      },
    });
    expect(defaults.paymentMethod).toBe('upi');
    expect(defaults.accountId).toBe(bank.id);

    expect(
      resolveAccountForPaymentMethod({
        accounts: allAccounts,
        transactionType: 'expense',
        paymentMethod: 'cash',
        defaultAccountId: bank.id,
        lastUsedAccountsByPaymentMethod: { cash: cash.id },
      }),
    ).toBe(cash.id);

    expect(
      resolveAccountForPaymentMethod({
        accounts: allAccounts,
        transactionType: 'expense',
        paymentMethod: 'credit_card',
        defaultAccountId: bank.id,
        lastUsedAccountsByPaymentMethod: { credit_card: card.id },
      }),
    ).toBe(card.id);

    expect(
      resolveAccountForPaymentMethod({
        accounts: allAccounts,
        transactionType: 'expense',
        paymentMethod: 'bank_transfer',
        defaultAccountId: bank.id,
        lastUsedAccountsByPaymentMethod: { bank_transfer: bank2.id },
      }),
    ).toBe(bank2.id);
  });

  it('10b. recurring transaction defaults pair bank with bank_transfer and fallback to compatible cash', () => {
    const bankRecurring = getRecurringTransactionDefaults([cash, bank, card]);
    expect(bankRecurring).toEqual({ accountId: bank.id, paymentMethod: 'bank_transfer' });
    expect(
      isAccountCompatibleWithPaymentMethod('bank', bankRecurring.paymentMethod, 'expense'),
    ).toBe(true);

    const cashOnlyRecurring = getRecurringTransactionDefaults([cash, card]);
    expect(cashOnlyRecurring).toEqual({ accountId: cash.id, paymentMethod: 'cash' });
    expect(
      isAccountCompatibleWithPaymentMethod('cash', cashOnlyRecurring.paymentMethod, 'expense'),
    ).toBe(true);
  });

  it('11-12. saving last-used preference updates only that method and does not overwrite shared default', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);

    const hdfc = await createAccount(db, {
      name: 'HDFC',
      type: 'bank',
      openingBalancePaise: 0,
      institutionCode: 'HDFC',
      institutionName: 'HDFC Bank',
    });
    const sbi = await createAccount(db, {
      name: 'SBI',
      type: 'bank',
      openingBalancePaise: 0,
      institutionCode: 'SBI',
      institutionName: 'State Bank of India',
    });

    await setDefaultAccount(db, hdfc.id);
    await setLastUsedAccountForPaymentMethod(db, 'upi', sbi.id);

    expect((await getAppSettings(db)).defaultAccountId).toBe(hdfc.id);
    const remembered = await getLastUsedAccountsByPaymentMethod(db);
    expect(remembered.upi).toBe(sbi.id);

    await archiveAccount(db, sbi.id, true);
    expect((await getLastUsedAccountsByPaymentMethod(db)).upi).toBeNull();
  });

  it('13. bank_transfer persists and displays as bank_transfer after create, edit, and reload (never coerced to credit_card)', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);

    const bankAcc = await createAccount(db, {
      name: 'ICICI',
      type: 'bank',
      openingBalancePaise: 100_000,
      institutionCode: 'ICICI',
      institutionName: 'ICICI Bank',
    });
    const cardAcc = await createAccount(db, {
      name: 'ICICI Card',
      type: 'credit_card',
      openingBalancePaise: 0,
    });
    const food = await createCategory(db, {
      name: 'Food',
      kind: 'expense',
      icon: 'food',
      color: '#000',
    });

    // Rejects bank_transfer on credit_card account instead of silently coercing to credit_card
    await expect(
      createTransaction(db, {
        type: 'expense',
        amountPaise: 5000,
        categoryId: food.id,
        accountId: cardAcc.id,
        paymentMethod: 'bank_transfer',
        localDate: '2026-11-20',
      }),
    ).rejects.toThrow(ValidationError);

    const created = await createTransaction(db, {
      type: 'expense',
      amountPaise: 5000,
      categoryId: food.id,
      accountId: bankAcc.id,
      paymentMethod: 'bank_transfer',
      localDate: '2026-11-20',
    });
    expect(created.paymentMethod).toBe('bank_transfer');

    await updateTransaction(db, created.id, {
      type: 'expense',
      amountPaise: 7500,
      categoryId: food.id,
      accountId: bankAcc.id,
      paymentMethod: 'bank_transfer',
      localDate: '2026-11-21',
    });
    const reloaded = await getTransaction(db, created.id);
    expect(reloaded?.paymentMethod).toBe('bank_transfer');
    expect(reloaded?.amountPaise).toBe(7500);
  });

  it('14. existing own-account transfers continue to work unchanged', async () => {
    const db = await createSqlJsClient();
    await migrate(db);

    const bank1 = await createAccount(db, {
      name: 'Bank 1',
      type: 'bank',
      openingBalancePaise: 50_000,
      institutionCode: 'HDFC',
    });
    const bank2 = await createAccount(db, {
      name: 'Bank 2',
      type: 'bank',
      openingBalancePaise: 10_000,
    });

    const transfer = await createTransaction(db, {
      type: 'transfer',
      amountPaise: 15_000,
      accountId: bank1.id,
      counterpartyAccountId: bank2.id,
      localDate: '2026-11-20',
    });
    expect(transfer.type).toBe('transfer');
    expect(transfer.accountId).toBe(bank1.id);
    expect(transfer.counterpartyAccountId).toBe(bank2.id);
  });

  it('15. setLastUsedAccountForPaymentMethod persists without emitting settings notification when notify is false and updates snapshot consistently', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    const dbSpy = jest.spyOn(expoClient, 'getDatabase').mockResolvedValue(db);

    const bank1 = await createAccount(db, {
      name: 'Bank 1',
      type: 'bank',
      openingBalancePaise: 50_000,
    });
    const bank2 = await createAccount(db, {
      name: 'Bank 2',
      type: 'bank',
      openingBalancePaise: 10_000,
    });

    const harness = createHookHarness(() => useKhisafeSnapshot(), undefined);
    let settingsNotifications = 0;
    const unsubscribe = onDataChanged(() => {
      settingsNotifications += 1;
    }, ['settings']);

    try {
      await harness.current.refresh();
      harness.rerender();

      // Persist with notify: false and update in-memory snapshot directly
      await setLastUsedAccountForPaymentMethod(db, 'upi', bank1.id, { notify: false });
      harness.current.updateLastUsedAccountInSnapshot('upi', bank1.id);
      harness.rerender();

      expect(settingsNotifications).toBe(0);
      expect((await getLastUsedAccountsByPaymentMethod(db)).upi).toBe(bank1.id);
      expect(harness.current.snapshot?.lastUsedAccountsByPaymentMethod?.upi).toBe(bank1.id);

      // Null account IDs clear both persisted value and in-memory snapshot
      await setLastUsedAccountForPaymentMethod(db, 'upi', null, { notify: false });
      harness.current.updateLastUsedAccountInSnapshot('upi', null);
      harness.rerender();

      expect(settingsNotifications).toBe(0);
      expect((await getLastUsedAccountsByPaymentMethod(db)).upi).toBeNull();
      expect(harness.current.snapshot?.lastUsedAccountsByPaymentMethod?.upi).toBeNull();

      // Errors reject before updating snapshot so stale preferences are not left behind
      await setLastUsedAccountForPaymentMethod(db, 'upi', bank1.id, { notify: false });
      harness.current.updateLastUsedAccountInSnapshot('upi', bank1.id);
      harness.rerender();

      let saveFailed = false;
      try {
        await setLastUsedAccountForPaymentMethod(db, 'upi', 'non-existent-account', {
          notify: false,
        });
        harness.current.updateLastUsedAccountInSnapshot('upi', 'non-existent-account');
      } catch {
        saveFailed = true;
      }
      expect(saveFailed).toBe(true);
      expect(harness.current.snapshot?.lastUsedAccountsByPaymentMethod?.upi).toBe(bank1.id);
      expect((await getLastUsedAccountsByPaymentMethod(db)).upi).toBe(bank1.id);

      // Default callers without options still emit settings notification
      await setLastUsedAccountForPaymentMethod(db, 'upi', bank2.id);
      expect(settingsNotifications).toBe(1);
      expect((await getLastUsedAccountsByPaymentMethod(db)).upi).toBe(bank2.id);
    } finally {
      unsubscribe();
      harness.unmount();
      dbSpy.mockRestore();
    }
  });
});
