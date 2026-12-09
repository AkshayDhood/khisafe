import { describe, expect, it } from '@jest/globals';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import type { DbClient } from '../src/core/database/connection/adapter';
import { MIGRATIONS, migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import {
  archiveAccount,
  createAccount,
  getAccount,
  listAccounts,
  updateAccount,
} from '../src/core/database/repositories/accounts';
import {
  getAppSettings,
  setBankAccountOnboardingCompleted,
  setDefaultAccount,
} from '../src/core/database/repositories/settings';
import { listTransactions } from '../src/core/database/repositories/transactions';
import { createBackup, parseAndValidateBackup, restoreBackup } from '../src/services/backup/backup';
import {
  ValidationError,
  isAccountCompatibleWithPaymentMethod,
} from '../src/shared/utils/validation';

async function migrateUpToVersion(db: DbClient, maxVersion: number): Promise<void> {
  await db.exec('PRAGMA foreign_keys = ON;');
  for (const migration of MIGRATIONS) {
    if (migration.version <= maxVersion) {
      await db.exec(migration.sql);
      await db.exec(`PRAGMA user_version = ${migration.version};`);
    }
  }
}

describe('Phase 1: Individual Bank Accounts Foundation', () => {
  it('1. creates a generic Cash account without bank metadata', async () => {
    const db = await createSqlJsClient();
    await migrate(db);

    const cash = await createAccount(db, {
      name: 'Wallet Cash',
      type: 'cash',
      openingBalancePaise: 150_000,
    });

    expect(cash.name).toBe('Wallet Cash');
    expect(cash.type).toBe('cash');
    expect(cash.openingBalancePaise).toBe(150_000);
    expect(cash.institutionCode).toBeNull();
    expect(cash.institutionName).toBeNull();
    expect(cash.lastFourDigits).toBeNull();

    const loaded = await getAccount(db, cash.id);
    expect(loaded).toEqual(cash);
  });

  it('2. creates a bank account with valid bank metadata and normalizes institutionCode', async () => {
    const db = await createSqlJsClient();
    await migrate(db);

    const hdfc = await createAccount(db, {
      name: 'HDFC Salary',
      type: 'bank',
      openingBalancePaise: 500_000,
      institutionCode: ' hdfc ',
      institutionName: ' HDFC Bank ',
      lastFourDigits: '4321',
    });

    expect(hdfc.institutionCode).toBe('HDFC');
    expect(hdfc.institutionName).toBe('HDFC Bank');
    expect(hdfc.lastFourDigits).toBe('4321');

    const loaded = await getAccount(db, hdfc.id);
    expect(loaded?.institutionCode).toBe('HDFC');
    expect(loaded?.institutionName).toBe('HDFC Bank');
    expect(loaded?.lastFourDigits).toBe('4321');
  });

  it('3. rejects invalid last-four-digit values on create and update', async () => {
    const db = await createSqlJsClient();
    await migrate(db);

    for (const badDigits of ['123', '12345', 'abcd', '12a4', '12 4']) {
      await expect(
        createAccount(db, {
          name: 'Bad Bank',
          type: 'bank',
          openingBalancePaise: 0,
          institutionCode: 'SBI',
          lastFourDigits: badDigits,
        }),
      ).rejects.toThrow(ValidationError);
    }

    const valid = await createAccount(db, {
      name: 'SBI Savings',
      type: 'bank',
      openingBalancePaise: 0,
      institutionCode: 'SBI',
      lastFourDigits: '1111',
    });

    await expect(
      updateAccount(db, valid.id, {
        name: 'SBI Savings',
        openingBalancePaise: 0,
        lastFourDigits: '99',
      }),
    ).rejects.toThrow(ValidationError);
  });

  it('4. updates bank metadata and preserves omitted metadata on partial update', async () => {
    const db = await createSqlJsClient();
    await migrate(db);

    const acc = await createAccount(db, {
      name: 'ICICI',
      type: 'bank',
      openingBalancePaise: 100_000,
      institutionCode: 'ICICI',
      institutionName: 'ICICI Bank',
      lastFourDigits: '1234',
    });

    // Partial update (legacy caller shape) must preserve existing bank metadata
    await updateAccount(db, acc.id, {
      name: 'ICICI Primary',
      openingBalancePaise: 120_000,
    });
    let loaded = await getAccount(db, acc.id);
    expect(loaded?.name).toBe('ICICI Primary');
    expect(loaded?.openingBalancePaise).toBe(120_000);
    expect(loaded?.institutionCode).toBe('ICICI');
    expect(loaded?.institutionName).toBe('ICICI Bank');
    expect(loaded?.lastFourDigits).toBe('1234');

    // Explicit bank metadata update
    await updateAccount(db, acc.id, {
      name: 'Axis Primary',
      openingBalancePaise: 120_000,
      institutionCode: 'axis',
      institutionName: 'Axis Bank',
      lastFourDigits: '9876',
    });
    loaded = await getAccount(db, acc.id);
    expect(loaded?.institutionCode).toBe('AXIS');
    expect(loaded?.institutionName).toBe('Axis Bank');
    expect(loaded?.lastFourDigits).toBe('9876');

    // Explicit clear with null
    await updateAccount(db, acc.id, {
      name: 'Generic Bank',
      openingBalancePaise: 120_000,
      institutionCode: null,
      institutionName: null,
      lastFourDigits: null,
    });
    loaded = await getAccount(db, acc.id);
    expect(loaded?.institutionCode).toBeNull();
    expect(loaded?.institutionName).toBeNull();
    expect(loaded?.lastFourDigits).toBeNull();
  });

  it('5. preserves existing account archive and restore behavior with bank metadata', async () => {
    const db = await createSqlJsClient();
    await migrate(db);

    await createAccount(db, {
      name: 'HDFC Primary',
      type: 'bank',
      openingBalancePaise: 0,
      institutionCode: 'HDFC',
      institutionName: 'HDFC Bank',
    });
    const acc = await createAccount(db, {
      name: 'Kotak',
      type: 'bank',
      openingBalancePaise: 250_000,
      institutionCode: 'KOTAK',
      institutionName: 'Kotak Mahindra Bank',
      lastFourDigits: '5555',
    });

    await archiveAccount(db, acc.id, true);
    expect((await getAccount(db, acc.id))?.isArchived).toBe(true);
    expect(await listAccounts(db, false)).toHaveLength(1);
    expect(await listAccounts(db, true)).toHaveLength(2);

    await archiveAccount(db, acc.id, false);
    const restored = await getAccount(db, acc.id);
    expect(restored?.isArchived).toBe(false);
    expect(restored?.institutionCode).toBe('KOTAK');
    expect(restored?.lastFourDigits).toBe('5555');
  });

  it('6. creates, updates, and clears shared defaultAccountId and exposes type compatibility helper', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);

    const hdfc = await createAccount(db, {
      name: 'HDFC',
      type: 'bank',
      openingBalancePaise: 100_000,
      institutionCode: 'HDFC',
    });
    const card = await createAccount(db, {
      name: 'ICICI Coral',
      type: 'credit_card',
      openingBalancePaise: 0,
      institutionCode: 'ICICI',
    });

    await setDefaultAccount(db, hdfc.id);
    expect((await getAppSettings(db)).defaultAccountId).toBe(hdfc.id);

    await expect(setDefaultAccount(db, null)).rejects.toThrow(ValidationError);
    expect((await getAppSettings(db)).defaultAccountId).toBe(hdfc.id);

    expect(isAccountCompatibleWithPaymentMethod(hdfc.type, 'bank_transfer', 'income')).toBe(true);
    expect(isAccountCompatibleWithPaymentMethod(hdfc.type, 'bank_transfer', 'expense')).toBe(true);
    expect(isAccountCompatibleWithPaymentMethod(card.type, 'credit_card', 'expense')).toBe(true);
    expect(isAccountCompatibleWithPaymentMethod(card.type, 'credit_card', 'income')).toBe(false);
    expect(isAccountCompatibleWithPaymentMethod(card.type, 'bank_transfer', 'transfer')).toBe(
      false,
    );
  });

  it('7. rejects invalid or archived default accounts and replaces defaultAccountId when archived', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);

    const hdfc = await createAccount(db, {
      name: 'HDFC',
      type: 'bank',
      openingBalancePaise: 0,
      institutionCode: 'HDFC',
    });
    const sbi = await createAccount(db, {
      name: 'SBI',
      type: 'bank',
      openingBalancePaise: 0,
      institutionCode: 'SBI',
    });

    await expect(setDefaultAccount(db, 'non-existent-id')).rejects.toThrow(ValidationError);

    await setDefaultAccount(db, hdfc.id);
    expect((await getAppSettings(db)).defaultAccountId).toBe(hdfc.id);

    await expect(archiveAccount(db, hdfc.id, true)).rejects.toThrow(ValidationError);
    await setDefaultAccount(db, sbi.id);
    await archiveAccount(db, hdfc.id, true);
    expect((await getAppSettings(db)).defaultAccountId).toBe(sbi.id);

    await expect(setDefaultAccount(db, hdfc.id)).rejects.toThrow(ValidationError);
  });

  it('8. migrates from existing expense or income default when only one is valid', async () => {
    const db = await createSqlJsClient();
    await migrateUpToVersion(db, 4);

    await db.run(
      `INSERT INTO accounts (id, name, type, opening_balance_paise, credit_limit_paise, is_archived, created_at, updated_at)
       VALUES ('acc-income', 'Salary Bank', 'bank', 1000, NULL, 0, '2026-01-01', '2026-01-01')`,
    );
    await db.run(
      `INSERT INTO app_settings (key, value) VALUES ('default_expense_account_id', ''), ('default_income_account_id', 'acc-income')`,
    );

    await migrate(db);
    const settings = await getAppSettings(db);
    expect(settings.defaultAccountId).toBe('acc-income');
  });

  it('9. migrates deterministically when old expense and income defaults differ (expense wins)', async () => {
    const db = await createSqlJsClient();
    await migrateUpToVersion(db, 4);

    await db.run(
      `INSERT INTO accounts (id, name, type, opening_balance_paise, credit_limit_paise, is_archived, created_at, updated_at)
       VALUES
         ('acc-exp', 'Expense Bank', 'bank', 1000, NULL, 0, '2026-01-01', '2026-01-01'),
         ('acc-inc', 'Income Bank', 'bank', 2000, NULL, 0, '2026-01-01', '2026-01-01')`,
    );
    await db.run(
      `INSERT INTO app_settings (key, value) VALUES ('default_expense_account_id', 'acc-exp'), ('default_income_account_id', 'acc-inc')`,
    );

    await migrate(db);
    const settings = await getAppSettings(db);
    expect(settings.defaultAccountId).toBe('acc-exp');
  });

  it('10. repairs defaultAccountId to an active account when neither old default is valid (missing or archived)', async () => {
    const db = await createSqlJsClient();
    await migrateUpToVersion(db, 4);

    await db.run(
      `INSERT INTO accounts (id, name, type, opening_balance_paise, credit_limit_paise, is_archived, created_at, updated_at)
       VALUES
         ('acc-archived', 'Old Bank', 'bank', 1000, NULL, 1, '2026-01-01', '2026-01-01'),
         ('acc-other', 'Other Bank', 'bank', 2000, NULL, 0, '2026-01-01', '2026-01-01')`,
    );
    await db.run(
      `INSERT INTO app_settings (key, value) VALUES ('default_expense_account_id', 'acc-archived'), ('default_income_account_id', 'missing-id')`,
    );

    await migrate(db);
    const settings = await getAppSettings(db);
    expect(settings.defaultAccountId).toBe('acc-other');
  });

  it('11. sets bankAccountOnboardingCompleted to true for existing installations and false for new ones', async () => {
    // New installation
    const freshDb = await createSqlJsClient();
    await migrate(freshDb);
    await seedIfEmpty(freshDb);
    expect((await getAppSettings(freshDb)).bankAccountOnboardingCompleted).toBe(false);

    await setBankAccountOnboardingCompleted(freshDb, true);
    expect((await getAppSettings(freshDb)).bankAccountOnboardingCompleted).toBe(true);

    // Existing installation upgrading from schema v4
    const existingDb = await createSqlJsClient();
    await migrateUpToVersion(existingDb, 4);
    await existingDb.run(
      `INSERT INTO accounts (id, name, type, opening_balance_paise, credit_limit_paise, is_archived, created_at, updated_at)
       VALUES ('acc-existing', 'Cash', 'cash', 5000, NULL, 0, '2026-01-01', '2026-01-01')`,
    );
    await migrate(existingDb);
    await seedIfEmpty(existingDb);
    expect((await getAppSettings(existingDb)).bankAccountOnboardingCompleted).toBe(true);
  });

  it('12. preserves new account metadata and settings in backup/restore and accepts older backups', async () => {
    const srcDb = await createSqlJsClient();
    await migrate(srcDb);
    await seedIfEmpty(srcDb);

    const sbi = await createAccount(srcDb, {
      name: 'SBI Main',
      type: 'bank',
      openingBalancePaise: 300_000,
      institutionCode: 'SBI',
      institutionName: 'State Bank of India',
      lastFourDigits: '7890',
    });
    await setDefaultAccount(srcDb, sbi.id);
    await setBankAccountOnboardingCompleted(srcDb, true);

    const exported = parseAndValidateBackup(JSON.stringify(await createBackup(srcDb)));

    // Restore onto a fresh installation
    const destDb = await createSqlJsClient();
    await migrate(destDb);
    await seedIfEmpty(destDb);
    await restoreBackup(destDb, exported);
    // Restore again to verify no duplicates
    await restoreBackup(destDb, exported);

    const restoredAccounts = await listAccounts(destDb);
    const restoredSbi = restoredAccounts.find((a) => a.id === sbi.id);
    expect(restoredSbi?.institutionCode).toBe('SBI');
    expect(restoredSbi?.institutionName).toBe('State Bank of India');
    expect(restoredSbi?.lastFourDigits).toBe('7890');
    expect(restoredAccounts.filter((a) => a.id === sbi.id)).toHaveLength(1);

    const destSettings = await getAppSettings(destDb);
    expect(destSettings.defaultAccountId).toBe(sbi.id);
    expect(destSettings.bankAccountOnboardingCompleted).toBe(true);

    // Older backup without new fields must still restore cleanly
    const legacyBackup = parseAndValidateBackup(
      JSON.stringify({
        format: 'khisafe-backup',
        version: 1,
        schemaVersion: 4,
        exportedAt: '2026-10-01T00:00:00Z',
        data: {
          accounts: [
            {
              id: 'legacy-acc-1',
              name: 'Legacy Bank',
              type: 'bank',
              opening_balance_paise: 10000,
              credit_limit_paise: null,
              is_archived: 0,
              created_at: '2026-10-01T00:00:00Z',
              updated_at: '2026-10-01T00:00:00Z',
            },
          ],
          categories: [],
          loans: [],
          transactions: [],
          loan_repayments: [],
          monthly_budgets: [],
          recurring_transactions: [],
          app_settings: [],
        },
      }),
    );
    await restoreBackup(destDb, legacyBackup);
    const legacyAcc = await getAccount(destDb, 'legacy-acc-1');
    expect(legacyAcc?.name).toBe('Legacy Bank');
    expect(legacyAcc?.institutionCode).toBeNull();
    expect((await getAppSettings(destDb)).bankAccountOnboardingCompleted).toBe(true);
  });

  it('13. leaves existing account and transaction records unchanged after migration 005', async () => {
    const db = await createSqlJsClient();
    await migrateUpToVersion(db, 4);

    await db.run(
      `INSERT INTO accounts (id, name, type, opening_balance_paise, credit_limit_paise, is_archived, created_at, updated_at)
       VALUES
         ('acc-cash-v4', 'Cash', 'cash', 25000, NULL, 0, '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z'),
         ('acc-arch-v4', 'Old Bank', 'bank', 80000, NULL, 1, '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z')`,
    );
    await db.run(
      `INSERT INTO categories (id, name, kind, icon, color, is_archived, sort_order, created_at, updated_at)
       VALUES ('cat-food-v4', 'Food', 'expense', 'food', '#ff9800', 0, 0, '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z')`,
    );
    await db.run(
      `INSERT INTO transactions (id, type, amount_paise, category_id, account_id, counterparty_account_id, payment_method, local_date, note, merchant, loan_id, linked_transaction_id, created_at, updated_at, local_time, transaction_datetime)
       VALUES ('tx-v4', 'expense', 4500, 'cat-food-v4', 'acc-cash-v4', NULL, 'cash', '2026-11-20', 'Dinner', NULL, NULL, NULL, '2026-11-20T19:00:00Z', '2026-11-20T19:00:00Z', '19:00:00', '2026-11-20T19:00:00')`,
    );

    // Run forward migration to v5
    await migrate(db);

    const accountsAfter = await listAccounts(db, true);
    const cashAfter = accountsAfter.find((a) => a.id === 'acc-cash-v4');
    const archivedAfter = accountsAfter.find((a) => a.id === 'acc-arch-v4');
    expect(cashAfter).toEqual({
      id: 'acc-cash-v4',
      name: 'Cash',
      type: 'cash',
      openingBalancePaise: 25_000,
      creditLimitPaise: null,
      isArchived: false,
      institutionCode: null,
      institutionName: null,
      lastFourDigits: null,
      createdAt: '2026-11-01T00:00:00Z',
      updatedAt: '2026-11-01T00:00:00Z',
    });
    expect(archivedAfter?.openingBalancePaise).toBe(80_000);
    expect(archivedAfter?.isArchived).toBe(true);

    const txsAfter = await listTransactions(db);
    expect(txsAfter).toHaveLength(1);
    expect(txsAfter[0]).toMatchObject({
      id: 'tx-v4',
      type: 'expense',
      amountPaise: 4500,
      accountId: 'acc-cash-v4',
      categoryId: 'cat-food-v4',
      paymentMethod: 'cash',
      localDate: '2026-11-20',
      note: 'Dinner',
    });
  });
});
