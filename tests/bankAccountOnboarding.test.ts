import { describe, expect, it, jest } from '@jest/globals';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import type { DbClient } from '../src/core/database/connection/adapter';
import { MIGRATIONS, migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import { listAccounts } from '../src/core/database/repositories/accounts';
import { getAppSettings } from '../src/core/database/repositories/settings';
import {
  completeBankAccountOnboarding,
  parseOptionalOpeningBalancePaise,
  shouldShowBankOnboarding,
  skipBankAccountOnboarding,
  toggleBankSelection,
} from '../src/features/onboarding/services/bankOnboardingService';
import BankOnboardingScreen from '../src/features/onboarding/screens/BankOnboardingScreen';
import { PREDEFINED_INDIAN_BANKS } from '../src/shared/constants/indianBanks';
import { DARK, LIGHT, makeStyles } from '../src/shared/theme/makeStyles';
import { ValidationError } from '../src/shared/utils/validation';

jest.mock('@expo/vector-icons', () => ({
  MaterialCommunityIcons: () => null,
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
  it('1. new installation with onboarding incomplete shows onboarding', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);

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

  it('10-11. skipping creates no bank accounts and persists onboarding completion', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    const accountsBefore = await listAccounts(db);

    await skipBankAccountOnboarding(db);

    const accountsAfter = await listAccounts(db);
    expect(accountsAfter).toEqual(accountsBefore);

    const settings = await getAppSettings(db);
    expect(settings.bankAccountOnboardingCompleted).toBe(true);
    expect(settings.defaultAccountId).toBeNull();
    expect(
      shouldShowBankOnboarding({
        locked: false,
        busy: false,
        snapshot: { bankAccountOnboardingCompleted: settings.bankAccountOnboardingCompleted },
      }),
    ).toBe(false);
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
});
