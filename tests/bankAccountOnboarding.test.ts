import { describe, expect, it, jest } from '@jest/globals';
import type { ReactElement } from 'react';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import type { DbClient } from '../src/core/database/connection/adapter';
import * as expoClient from '../src/core/database/connection/expoClient';
import { MIGRATIONS, migrate } from '../src/core/database/initialization/migrate';
import { onDataChanged } from '../src/core/database/initialization/notify';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import { createAccount, listAccounts } from '../src/core/database/repositories/accounts';
import { getAppSettings, setDefaultAccount } from '../src/core/database/repositories/settings';
import { useKhisafeSnapshot } from '../src/features/home/hooks/useKhisafeSnapshot';
import {
  completeBankAccountOnboarding,
  parseOptionalOpeningBalancePaise,
  shouldShowBankOnboarding,
  skipBankAccountOnboarding,
  toggleBankSelection,
} from '../src/features/onboarding/services/bankOnboardingService';
import BankOnboardingScreen from '../src/features/onboarding/screens/BankOnboardingScreen';
import Button from '../src/shared/components/Button/Button';
import { PREDEFINED_INDIAN_BANKS } from '../src/shared/constants/indianBanks';
import { DARK, LIGHT, makeStyles } from '../src/shared/theme/makeStyles';
import { ValidationError } from '../src/shared/utils/validation';
import { createHookHarness } from './setup/hookTestRunner';

jest.mock('@expo/vector-icons', () => ({
  MaterialCommunityIcons: () => null,
}));

jest.mock('react-native', () => ({
  ...jest.requireActual<typeof import('react-native')>('react-native'),
  AppState: {
    addEventListener: jest.fn(() => ({ remove: jest.fn() })),
  },
  PermissionsAndroid: {
    PERMISSIONS: { RECEIVE_SMS: 'android.permission.RECEIVE_SMS' },
    check: jest.fn(async () => false),
  },
}));

async function migrateUpToVersion(db: DbClient, maxVersion: number): Promise<void> {
  await db.exec('PRAGMA foreign_keys = ON;');
  for (const migration of MIGRATIONS) {
    if (migration.version <= maxVersion) {
      await db.exec(migration.sql);
      await db.exec(`PRAGMA user_version = ${migration.version};`);
    }
  }
}

describe('Phase 2: First-Launch Bank Account Onboarding', () => {
  it('1. new installation seeds Cash and Credit Card without generic Bank Account and shows onboarding', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);

    const seededAccounts = await listAccounts(db);
    expect(seededAccounts.map((account) => account.type).sort()).toEqual(['cash', 'credit_card']);
    expect(seededAccounts.some((account) => account.name === 'Bank Account')).toBe(false);

    const settings = await getAppSettings(db);
    expect(settings.bankAccountOnboardingCompleted).toBe(false);
    expect(
      shouldShowBankOnboarding({
        locked: false,
        busy: false,
        snapshot: { bankAccountOnboardingCompleted: settings.bankAccountOnboardingCompleted },
      }),
    ).toBe(true);
  });

  it('2. existing installation with onboarding completed (or locked/busy/widget) does not show onboarding', async () => {
    const db = await createSqlJsClient();
    await migrateUpToVersion(db, 4);
    await db.run(
      `INSERT INTO accounts (id, name, type, opening_balance_paise, credit_limit_paise, is_archived, created_at, updated_at)
       VALUES ('acc-1', 'Cash', 'cash', 1000, NULL, 0, '2026-01-01', '2026-01-01')`,
    );
    await migrate(db);
    await seedIfEmpty(db);

    const settings = await getAppSettings(db);
    expect(settings.bankAccountOnboardingCompleted).toBe(true);
    expect(
      shouldShowBankOnboarding({
        locked: false,
        busy: false,
        snapshot: { bankAccountOnboardingCompleted: settings.bankAccountOnboardingCompleted },
      }),
    ).toBe(false);

    // Also never show while locked, busy, null snapshot, or widget quick-add
    expect(
      shouldShowBankOnboarding({
        locked: true,
        busy: false,
        snapshot: { bankAccountOnboardingCompleted: false },
      }),
    ).toBe(false);
    expect(
      shouldShowBankOnboarding({
        locked: false,
        busy: true,
        snapshot: { bankAccountOnboardingCompleted: false },
      }),
    ).toBe(false);
    expect(
      shouldShowBankOnboarding({
        locked: false,
        busy: false,
        snapshot: null,
      }),
    ).toBe(false);
    expect(
      shouldShowBankOnboarding({
        locked: false,
        busy: false,
        snapshot: { bankAccountOnboardingCompleted: false },
        widgetAddScreen: true,
      }),
    ).toBe(false);
  });

  it('3. selecting multiple banks creates exactly one account per selected bank', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    const initialCount = (await listAccounts(db)).length;

    const result = await completeBankAccountOnboarding(db, {
      entries: [
        { institutionCode: 'HDFC', openingBalancePaise: 100_000 },
        { institutionCode: 'SBI', openingBalancePaise: 250_000 },
      ],
      defaultInstitutionCode: 'SBI',
    });

    expect(result.accounts).toHaveLength(2);
    const allAccounts = await listAccounts(db);
    expect(allAccounts).toHaveLength(initialCount + 2);

    const hdfc = allAccounts.find((a) => a.institutionCode === 'HDFC');
    const sbi = allAccounts.find((a) => a.institutionCode === 'SBI');
    expect(hdfc?.type).toBe('bank');
    expect(hdfc?.name).toBe('HDFC Bank');
    expect(hdfc?.institutionName).toBe('HDFC Bank');
    expect(hdfc?.lastFourDigits).toBeNull();
    expect(sbi?.type).toBe('bank');
    expect(sbi?.name).toBe('State Bank of India');
    expect(sbi?.lastFourDigits).toBeNull();
  });

  it('4. prevents duplicate bank selection in helper and service', async () => {
    let selected = toggleBankSelection([], 'HDFC');
    selected = toggleBankSelection(selected, 'SBI');
    expect(selected).toEqual(['HDFC', 'SBI']);

    // Toggling existing code removes it rather than duplicating
    selected = toggleBankSelection(selected, 'HDFC');
    expect(selected).toEqual(['SBI']);

    // Duplicate entries passed directly to service are rejected
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    await expect(
      completeBankAccountOnboarding(db, {
        entries: [
          { institutionCode: 'HDFC', openingBalancePaise: 0 },
          { institutionCode: 'HDFC', openingBalancePaise: 1000 },
        ],
        defaultInstitutionCode: 'HDFC',
      }),
    ).rejects.toThrow(ValidationError);
  });

  it('5. optional opening balance defaults to zero', () => {
    expect(parseOptionalOpeningBalancePaise('')).toBe(0);
    expect(parseOptionalOpeningBalancePaise('   ')).toBe(0);
    expect(parseOptionalOpeningBalancePaise('0')).toBe(0);
  });

  it('6. valid opening balances are persisted correctly', async () => {
    expect(parseOptionalOpeningBalancePaise('1500.50')).toBe(150_050);
    expect(parseOptionalOpeningBalancePaise('25,000')).toBe(2_500_000);

    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);

    const { accounts } = await completeBankAccountOnboarding(db, {
      entries: [
        {
          institutionCode: 'ICICI',
          openingBalancePaise: parseOptionalOpeningBalancePaise('1500.50'),
        },
      ],
    });

    expect(accounts[0]?.openingBalancePaise).toBe(150_050);
  });

  it('7. invalid balances are rejected', () => {
    for (const invalid of ['-100', 'abc', '12.345', '10..2']) {
      expect(() => parseOptionalOpeningBalancePaise(invalid)).toThrow(ValidationError);
    }
  });

  it('8. one selected bank becomes default automatically and legacy defaults stay untouched', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);

    const { accounts, defaultAccountId } = await completeBankAccountOnboarding(db, {
      entries: [{ institutionCode: 'AXIS', openingBalancePaise: 0 }],
    });

    expect(defaultAccountId).toBe(accounts[0]!.id);
    const settings = await getAppSettings(db);
    expect(settings.defaultAccountId).toBe(accounts[0]!.id);
    expect(settings.defaultExpenseAccountId).toBeNull();
    expect(settings.defaultIncomeAccountId).toBeNull();
    expect(settings.bankAccountOnboardingCompleted).toBe(true);
  });

  it('9. multiple selected banks require explicit default selection', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);

    await expect(
      completeBankAccountOnboarding(db, {
        entries: [
          { institutionCode: 'KOTAK', openingBalancePaise: 0 },
          { institutionCode: 'PNB', openingBalancePaise: 0 },
        ],
      }),
    ).rejects.toThrow(ValidationError);

    const result = await completeBankAccountOnboarding(db, {
      entries: [
        { institutionCode: 'KOTAK', openingBalancePaise: 1000 },
        { institutionCode: 'PNB', openingBalancePaise: 2000 },
      ],
      defaultInstitutionCode: 'PNB',
    });

    const pnb = result.accounts.find((a) => a.institutionCode === 'PNB');
    expect(result.defaultAccountId).toBe(pnb?.id);
    expect((await getAppSettings(db)).defaultAccountId).toBe(pnb?.id);
  });

  it('10-11. skipping creates exactly one generic Bank Account as default, is idempotent, and reuses existing active bank', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);

    await Promise.all([skipBankAccountOnboarding(db), skipBankAccountOnboarding(db)]);
    await skipBankAccountOnboarding(db);

    const accountsAfter = await listAccounts(db);
    const bankAccounts = accountsAfter.filter((account) => account.type === 'bank');
    expect(bankAccounts).toHaveLength(1);
    expect(bankAccounts[0]?.name).toBe('Bank Account');
    expect(bankAccounts[0]?.openingBalancePaise).toBe(0);

    const settings = await getAppSettings(db);
    expect(settings.bankAccountOnboardingCompleted).toBe(true);
    expect(settings.defaultAccountId).toBe(bankAccounts[0]?.id);
    expect(
      shouldShowBankOnboarding({
        locked: false,
        busy: false,
        snapshot: { bankAccountOnboardingCompleted: settings.bankAccountOnboardingCompleted },
      }),
    ).toBe(false);

    // If an active bank account already exists before skip, do not create another generic one
    const dbWithBank = await createSqlJsClient();
    await migrate(dbWithBank);
    await seedIfEmpty(dbWithBank);
    const existingBank = await createAccount(dbWithBank, {
      name: 'Existing Bank',
      type: 'bank',
      openingBalancePaise: 50_000,
    });
    const cash = (await listAccounts(dbWithBank)).find((account) => account.type === 'cash')!;
    await setDefaultAccount(dbWithBank, cash.id);

    await skipBankAccountOnboarding(dbWithBank);

    const banksAfterSkip = (await listAccounts(dbWithBank)).filter(
      (account) => account.type === 'bank',
    );
    expect(banksAfterSkip).toHaveLength(1);
    expect(banksAfterSkip[0]?.id).toBe(existingBank.id);
    expect((await getAppSettings(dbWithBank)).defaultAccountId).toBe(existingBank.id);
  });

  it('11b. onboarding cannot complete without an active bank or with an invalid/archived default', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);

    await expect(completeBankAccountOnboarding(db, { entries: [] })).rejects.toThrow(
      ValidationError,
    );
    expect((await getAppSettings(db)).bankAccountOnboardingCompleted).toBe(false);

    await expect(
      completeBankAccountOnboarding(db, {
        entries: [
          { institutionCode: 'HDFC', openingBalancePaise: 1000 },
          { institutionCode: 'SBI', openingBalancePaise: 2000 },
        ],
        defaultInstitutionCode: 'ICICI',
      }),
    ).rejects.toThrow(ValidationError);
    expect((await getAppSettings(db)).bankAccountOnboardingCompleted).toBe(false);

    // Archived bank cannot satisfy default invariant
    await db.run(
      `INSERT INTO accounts (id, name, type, opening_balance_paise, credit_limit_paise, is_archived, created_at, updated_at)
       VALUES ('arch-bank', 'Archived Bank', 'bank', 0, NULL, 1, '2026-01-01', '2026-01-01')`,
    );
    await db.run("UPDATE app_settings SET value = 'arch-bank' WHERE key = 'default_account_id'");
    await skipBankAccountOnboarding(db);
    const afterSkip = await listAccounts(db);
    const activeBank = afterSkip.find((account) => account.type === 'bank' && !account.isArchived);
    expect(activeBank).toBeDefined();
    expect((await getAppSettings(db)).defaultAccountId).toBe(activeBank?.id);
  });

  it('12. account creation failure does not mark onboarding completed', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    const accountsBefore = await listAccounts(db);

    await expect(
      completeBankAccountOnboarding(db, {
        entries: [
          { institutionCode: 'BOB', openingBalancePaise: 5000 },
          { institutionCode: 'CANARA', openingBalancePaise: -1 },
        ],
        defaultInstitutionCode: 'BOB',
      }),
    ).rejects.toThrow(ValidationError);

    expect(await listAccounts(db)).toEqual(accountsBefore);
    expect((await getAppSettings(db)).bankAccountOnboardingCompleted).toBe(false);
  });

  it('13. repeated Continue action does not create duplicate accounts', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    const initialCount = (await listAccounts(db)).length;

    await Promise.all([
      completeBankAccountOnboarding(db, {
        entries: [{ institutionCode: 'IDFC_FIRST', openingBalancePaise: 10_000 }],
      }),
      completeBankAccountOnboarding(db, {
        entries: [{ institutionCode: 'IDFC_FIRST', openingBalancePaise: 10_000 }],
      }),
    ]);

    const accountsAfter = await listAccounts(db);
    expect(accountsAfter).toHaveLength(initialCount + 1);
    expect(accountsAfter.filter((a) => a.institutionCode === 'IDFC_FIRST')).toHaveLength(1);
  });

  it('14. theme behavior works with existing LIGHT and DARK theme conventions', () => {
    const lightStyles = makeStyles(LIGHT);
    const darkStyles = makeStyles(DARK);

    expect(lightStyles.appRoot.backgroundColor).toBe(LIGHT.background);
    expect(darkStyles.appRoot.backgroundColor).toBe(DARK.background);
    expect(typeof BankOnboardingScreen).toBe('function');
  });

  it('15. exposes exact 10 predefined Indian banks without affecting existing flows', () => {
    expect(PREDEFINED_INDIAN_BANKS).toHaveLength(10);
    expect(PREDEFINED_INDIAN_BANKS.map((b) => b.institutionCode)).toEqual([
      'SBI',
      'HDFC',
      'ICICI',
      'AXIS',
      'KOTAK',
      'PNB',
      'BOB',
      'CANARA',
      'UNION',
      'IDFC_FIRST',
    ]);
  });

  it('16. completeBankAccountOnboarding notifies only after commit and never on rollback', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);

    let inTransaction = false;
    const eventsDuringTx: string[] = [];
    const eventsAfterCommit: string[] = [];
    const wrappedDb: DbClient = {
      exec: (sql, ctx) => db.exec(sql, ctx),
      get: (sql, params) => db.get(sql, params),
      all: (sql, params) => db.all(sql, params),
      run: (sql, params) => db.run(sql, params),
      withTransaction: (fn) => db.withTransaction(fn),
      withExclusiveTransaction: (fn) =>
        db.withExclusiveTransaction(async (txDb) => {
          inTransaction = true;
          try {
            return await fn(txDb);
          } finally {
            inTransaction = false;
          }
        }),
    };

    const unsubscribe = onDataChanged((scope) => {
      if (inTransaction) eventsDuringTx.push(String(scope));
      else eventsAfterCommit.push(String(scope));
    });

    try {
      await completeBankAccountOnboarding(wrappedDb, {
        entries: [{ institutionCode: 'HDFC', openingBalancePaise: 10_000 }],
      });
      expect(eventsDuringTx).toEqual([]);
      expect(eventsAfterCommit).toEqual(['accounts', 'settings']);

      // Rollback must not emit notifications
      eventsDuringTx.length = 0;
      eventsAfterCommit.length = 0;
      const rollbackDb = await createSqlJsClient();
      await migrate(rollbackDb);
      await seedIfEmpty(rollbackDb);
      const { createAccount: createAcc } =
        await import('../src/core/database/repositories/accounts');
      await createAcc(rollbackDb, {
        name: 'SBI Existing',
        type: 'bank',
        openingBalancePaise: 1000,
        institutionCode: 'SBI',
        institutionName: 'State Bank of India',
      });
      eventsDuringTx.length = 0;
      eventsAfterCommit.length = 0;
      await expect(
        completeBankAccountOnboarding(rollbackDb, {
          entries: [{ institutionCode: 'SBI', openingBalancePaise: 5000 }],
        }),
      ).rejects.toThrow(ValidationError);
      expect(eventsDuringTx).toEqual([]);
      expect(eventsAfterCommit).toEqual([]);
    } finally {
      unsubscribe();
    }
  });

  it('17. skipBankAccountOnboarding notifies only after commit and never on rollback', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);

    let inTransaction = false;
    const eventsDuringTx: string[] = [];
    const eventsAfterCommit: string[] = [];
    let shouldFail = false;
    const wrappedDb: DbClient = {
      exec: (sql, ctx) => db.exec(sql, ctx),
      get: (sql, params) => db.get(sql, params),
      all: (sql, params) => db.all(sql, params),
      run: async (sql, params) => {
        if (shouldFail) throw new Error('Injected skip failure');
        return db.run(sql, params);
      },
      withTransaction: (fn) => db.withTransaction(fn),
      withExclusiveTransaction: (fn) =>
        db.withExclusiveTransaction(async (txDb) => {
          inTransaction = true;
          try {
            return await fn({
              exec: (sql, ctx) => txDb.exec(sql, ctx),
              get: (sql, params) => txDb.get(sql, params),
              all: (sql, params) => txDb.all(sql, params),
              run: wrappedDb.run,
              withTransaction: (inner) => txDb.withTransaction(inner),
              withExclusiveTransaction: (inner) => txDb.withExclusiveTransaction(inner),
            });
          } finally {
            inTransaction = false;
          }
        }),
    };

    const unsubscribe = onDataChanged((scope) => {
      if (inTransaction) eventsDuringTx.push(String(scope));
      else eventsAfterCommit.push(String(scope));
    });

    try {
      shouldFail = true;
      await expect(skipBankAccountOnboarding(wrappedDb)).rejects.toThrow('Injected skip failure');
      expect(eventsDuringTx).toEqual([]);
      expect(eventsAfterCommit).toEqual([]);

      shouldFail = false;
      await skipBankAccountOnboarding(wrappedDb);
      expect(eventsDuringTx).toEqual([]);
      expect(eventsAfterCommit).toEqual(['accounts', 'settings']);
    } finally {
      unsubscribe();
    }
  });

  it('18. useKhisafeSnapshot strict refresh awaits completed onboarding and surfaces refresh errors', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    const spy = jest.spyOn(expoClient, 'getDatabase').mockResolvedValue(db);

    const harness = createHookHarness(() => useKhisafeSnapshot(), undefined);
    try {
      await harness.current.refresh();
      harness.rerender();
      expect(harness.current.snapshot?.bankAccountOnboardingCompleted).toBe(false);

      await completeBankAccountOnboarding(db, {
        entries: [{ institutionCode: 'SBI', openingBalancePaise: 25_000 }],
      });
      await harness.current.refresh({ throwOnError: true });
      harness.rerender();
      expect(harness.current.snapshot?.bankAccountOnboardingCompleted).toBe(true);

      // Strict refresh surfaces errors while non-strict refresh retains existing error-state behavior
      spy.mockRejectedValueOnce(new Error('SQLCipher unavailable'));
      await expect(harness.current.refresh({ throwOnError: true })).rejects.toThrow(
        'SQLCipher unavailable',
      );

      spy.mockRejectedValueOnce(new Error('Non-strict failure'));
      await harness.current.refresh();
      harness.rerender();
      expect(harness.current.error).toBe('Non-strict failure');
    } finally {
      harness.unmount();
      spy.mockRestore();
    }
  });

  it('19. BankOnboardingScreen restores submitting state on failure and allows retry', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);

    let failComplete = true;
    const onComplete = jest.fn(async () => {
      if (failComplete) {
        throw new Error('Strict refresh failed');
      }
    });
    const styles = makeStyles(LIGHT);

    const findElements = (
      node: unknown,
      predicate: (el: ReactElement<Record<string, unknown>>) => boolean,
    ): ReactElement<Record<string, unknown>>[] => {
      if (!node || typeof node !== 'object') return [];
      if (Array.isArray(node)) return node.flatMap((child) => findElements(child, predicate));
      const el = node as ReactElement<Record<string, unknown>>;
      const matches = predicate(el) ? [el] : [];
      const children = el.props?.children;
      return children ? [...matches, ...findElements(children, predicate)] : matches;
    };

    const harness = createHookHarness(
      () =>
        BankOnboardingScreen({
          colors: LIGHT,
          styles,
          insets: { top: 0, right: 0, bottom: 0, left: 0 },
          inTabNavigator: false,
          openDatabase: async () => db,
          onComplete,
        }),
      undefined,
    );

    try {
      // Tap "Skip for now" when onComplete rejects -> error surfaced and button re-enabled via finally
      const skipBtn = findElements(
        harness.current,
        (el) => el.type === Button && el.props.label === 'Skip for now',
      )[0]!;
      await Promise.resolve((skipBtn.props.onPress as () => unknown)());
      await new Promise((r) => setTimeout(r, 20));
      harness.rerender();
      expect(onComplete).toHaveBeenCalledTimes(1);
      const skipBtnAfterFail = findElements(
        harness.current,
        (el) => el.type === Button && el.props.label === 'Skip for now',
      )[0]!;
      expect(skipBtnAfterFail.props.disabled).toBe(false);

      // Retry succeeds
      failComplete = false;
      await Promise.resolve((skipBtnAfterFail.props.onPress as () => unknown)());
      await new Promise((r) => setTimeout(r, 20));
      harness.rerender();
      expect(onComplete).toHaveBeenCalledTimes(2);
      expect((await getAppSettings(db)).bankAccountOnboardingCompleted).toBe(true);
    } finally {
      harness.unmount();
    }
  });
});
