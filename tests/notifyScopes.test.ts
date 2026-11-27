import { describe, expect, it, jest } from '@jest/globals';
import * as expoClient from '../src/core/database/connection/expoClient';
import { migrate } from '../src/core/database/initialization/migrate';
import { notifyDataChanged, onDataChanged } from '../src/core/database/initialization/notify';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import { createAccount, listAccounts } from '../src/core/database/repositories/accounts';
import { listCategories } from '../src/core/database/repositories/categories';
import { createFixedDeposit } from '../src/core/database/repositories/fixedDeposits';
import * as settingsRepo from '../src/core/database/repositories/settings';
import { createTransaction } from '../src/core/database/repositories/transactions';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import { useKhisafeSnapshot } from '../src/features/home/hooks/useKhisafeSnapshot';
import { createHookHarness } from './setup/hookTestRunner';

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

describe('Notification Scope Contract & Snapshot Isolation', () => {
  it('routes unscoped, scoped, and all-only subscribers according to scope contract', async () => {
    const unscopedCalls: (string | undefined)[] = [];
    const scopedCalls: (string | undefined)[] = [];
    const allOnlyCalls: (string | undefined)[] = [];

    const unsub1 = onDataChanged((scope) => {
      unscopedCalls.push(scope);
    });
    const unsub2 = onDataChanged(
      (scope) => {
        scopedCalls.push(scope);
      },
      ['accounts', 'categories', 'all'],
    );
    const unsub3 = onDataChanged(
      (scope) => {
        allOnlyCalls.push(scope);
      },
      ['all'],
    );

    try {
      await notifyDataChanged('transactions');
      await notifyDataChanged('investments');
      await notifyDataChanged('accounts');
      await notifyDataChanged('all');

      expect(unscopedCalls).toEqual(['transactions', 'investments', 'accounts', 'all']);
      expect(scopedCalls).toEqual(['accounts', 'all']);
      expect(allOnlyCalls).toEqual(['all']);
    } finally {
      unsub1();
      unsub2();
      unsub3();
    }
  });

  it('does not reload useKhisafeSnapshot on transaction or investment saves, but reloads on accounts and all', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);

    const dbSpy = jest.spyOn(expoClient, 'getDatabase').mockResolvedValue(db);
    const snapshotSettingsSpy = jest.spyOn(settingsRepo, 'getAppSettings');
    const accounts = await listAccounts(db);
    const categories = await listCategories(db);
    const expenseCat = categories.find((c) => c.kind === 'expense') ?? categories[0];

    const harness = createHookHarness(() => useKhisafeSnapshot(), undefined);
    try {
      await harness.current.refresh();
      harness.rerender();
      await new Promise((r) => setTimeout(r, 20));

      snapshotSettingsSpy.mockClear();
      await createTransaction(db, {
        type: 'expense',
        amountPaise: 15000,
        accountId: accounts[0].id,
        categoryId: expenseCat.id,
        localDate: '2026-11-27',
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(snapshotSettingsSpy).toHaveBeenCalledTimes(0);

      snapshotSettingsSpy.mockClear();
      await createFixedDeposit(db, {
        bankName: 'Scope FD',
        principalPaise: 500000,
        interestRate: 7.0,
        startDate: '2026-01-01',
        tenure: { years: 1, months: 0, days: 0 },
        maturityDate: '2027-01-01',
        payoutType: 'cumulative',
        compoundingFrequency: 'quarterly',
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(snapshotSettingsSpy).toHaveBeenCalledTimes(0);

      // Account change still refreshes snapshot
      snapshotSettingsSpy.mockClear();
      await createAccount(db, {
        name: 'New Bank',
        type: 'bank',
        openingBalancePaise: 10000,
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(snapshotSettingsSpy).toHaveBeenCalledTimes(1);

      // Explicit 'all' notification still refreshes snapshot
      snapshotSettingsSpy.mockClear();
      await notifyDataChanged('all');
      expect(snapshotSettingsSpy).toHaveBeenCalledTimes(1);
    } finally {
      harness.unmount();
      snapshotSettingsSpy.mockRestore();
      dbSpy.mockRestore();
    }
  });
});
