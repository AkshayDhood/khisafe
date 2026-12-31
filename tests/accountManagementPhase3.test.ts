import { describe, expect, it } from '@jest/globals';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import {
  archiveAccount,
  createAccount,
  deriveCustomInstitutionCode,
  getAccount,
  listAccounts,
  updateAccount,
} from '../src/core/database/repositories/accounts';
import { createCategory } from '../src/core/database/repositories/categories';
import {
  getAppSettings,
  getLastUsedAccountsByPaymentMethod,
  setDefaultAccount,
  setLastUsedAccountForPaymentMethod,
} from '../src/core/database/repositories/settings';
import {
  createTransaction,
  listTransactions,
} from '../src/core/database/repositories/transactions';
import { computeAccountBalance } from '../src/features/home/services/accounting';
import { PREDEFINED_INDIAN_BANKS } from '../src/shared/constants/indianBanks';
import { ValidationError } from '../src/shared/utils/validation';

describe('Phase 3: Account Management and Shared Default Account', () => {
  it('1. creates a predefined bank account', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    const hdfcPreset = PREDEFINED_INDIAN_BANKS.find((b) => b.institutionCode === 'HDFC')!;

    const account = await createAccount(db, {
      name: 'HDFC Salary',
      type: 'bank',
      openingBalancePaise: 120_000,
      institutionCode: hdfcPreset.institutionCode,
      institutionName: hdfcPreset.institutionName,
      lastFourDigits: '4321',
    });

    expect(account.type).toBe('bank');
    expect(account.institutionCode).toBe('HDFC');
    expect(account.institutionName).toBe('HDFC Bank');
    expect(account.lastFourDigits).toBe('4321');
  });

  it('2. creates a custom bank account with derived normalized institutionCode', async () => {
    const db = await createSqlJsClient();
    await migrate(db);

    const code = deriveCustomInstitutionCode('Federal Bank');
    expect(code).toBe('FEDERAL_BANK');
    expect(deriveCustomInstitutionCode('hdfc bank')).toBe('HDFC');

    const custom = await createAccount(db, {
      name: 'Federal Primary',
      type: 'bank',
      openingBalancePaise: 50_000,
      institutionCode: code,
      institutionName: 'Federal Bank',
      lastFourDigits: '9988',
    });

    expect(custom.institutionCode).toBe('FEDERAL_BANK');
    expect(custom.institutionName).toBe('Federal Bank');
  });

  it('3. rejects duplicate active institutionCode for predefined and custom banks', async () => {
    const db = await createSqlJsClient();
    await migrate(db);

    await createAccount(db, {
      name: 'SBI Main',
      type: 'bank',
      openingBalancePaise: 0,
      institutionCode: 'SBI',
      institutionName: 'State Bank of India',
    });

    await expect(
      createAccount(db, {
        name: 'SBI Second',
        type: 'bank',
        openingBalancePaise: 0,
        institutionCode: ' sbi ',
        institutionName: 'State Bank of India',
      }),
    ).rejects.toThrow(ValidationError);

    const customCode = deriveCustomInstitutionCode('Yes Bank');
    await createAccount(db, {
      name: 'Yes Bank',
      type: 'bank',
      openingBalancePaise: 0,
      institutionCode: customCode,
      institutionName: 'Yes Bank',
    });

    await expect(
      createAccount(db, {
        name: 'Yes Bank 2',
        type: 'bank',
        openingBalancePaise: 0,
        institutionCode: deriveCustomInstitutionCode('yes bank'),
        institutionName: 'Yes Bank',
      }),
    ).rejects.toThrow(ValidationError);
  });

  it('4. updates an account without creating duplicates and blocks conflicting bank change', async () => {
    const db = await createSqlJsClient();
    await migrate(db);

    const hdfc = await createAccount(db, {
      name: 'HDFC',
      type: 'bank',
      openingBalancePaise: 10_000,
      institutionCode: 'HDFC',
      institutionName: 'HDFC Bank',
    });
    const icici = await createAccount(db, {
      name: 'ICICI',
      type: 'bank',
      openingBalancePaise: 20_000,
      institutionCode: 'ICICI',
      institutionName: 'ICICI Bank',
    });

    // Updating own account keeping HDFC succeeds
    await updateAccount(db, hdfc.id, {
      name: 'HDFC Updated',
      openingBalancePaise: 15_000,
      institutionCode: 'HDFC',
      institutionName: 'HDFC Bank',
      lastFourDigits: '1122',
    });
    expect((await getAccount(db, hdfc.id))?.name).toBe('HDFC Updated');

    // Updating ICICI to HDFC must fail
    await expect(
      updateAccount(db, icici.id, {
        name: 'ICICI to HDFC',
        openingBalancePaise: 20_000,
        institutionCode: 'HDFC',
        institutionName: 'HDFC Bank',
      }),
    ).rejects.toThrow(ValidationError);
  });

  it('5. rejects restoring an archived bank account when an active account has the same institutionCode', async () => {
    const db = await createSqlJsClient();
    await migrate(db);

    await createAccount(db, {
      name: 'HDFC Keep',
      type: 'bank',
      openingBalancePaise: 0,
      institutionCode: 'HDFC',
      institutionName: 'HDFC Bank',
    });
    const axis1 = await createAccount(db, {
      name: 'Axis Old',
      type: 'bank',
      openingBalancePaise: 0,
      institutionCode: 'AXIS',
      institutionName: 'Axis Bank',
    });
    await archiveAccount(db, axis1.id, true);

    const axis2 = await createAccount(db, {
      name: 'Axis New',
      type: 'bank',
      openingBalancePaise: 0,
      institutionCode: 'AXIS',
      institutionName: 'Axis Bank',
    });

    await expect(archiveAccount(db, axis1.id, false)).rejects.toThrow(ValidationError);
    expect((await getAccount(db, axis1.id))?.isArchived).toBe(true);

    // Once axis2 is archived, axis1 can be restored
    await archiveAccount(db, axis2.id, true);
    await archiveAccount(db, axis1.id, false);
    expect((await getAccount(db, axis1.id))?.isArchived).toBe(false);
  });

  it('6. allows multiple generic Cash and Bank accounts without bank metadata', async () => {
    const db = await createSqlJsClient();
    await migrate(db);

    const cash1 = await createAccount(db, {
      name: 'Wallet',
      type: 'cash',
      openingBalancePaise: 5000,
    });
    const cash2 = await createAccount(db, {
      name: 'Home Cash',
      type: 'cash',
      openingBalancePaise: 10_000,
    });
    const bank1 = await createAccount(db, {
      name: 'Secondary Bank',
      type: 'bank',
      openingBalancePaise: 100_000,
    });

    expect(cash1.institutionCode).toBeNull();
    expect(cash2.institutionCode).toBeNull();
    expect(bank1.institutionCode).toBeNull();
  });

  it('7. edits bank metadata including institution and last four digits', async () => {
    const db = await createSqlJsClient();
    await migrate(db);

    const bank = await createAccount(db, {
      name: 'My Bank',
      type: 'bank',
      openingBalancePaise: 0,
    });

    await updateAccount(db, bank.id, {
      name: 'Kotak Salary',
      openingBalancePaise: 25_000,
      institutionCode: 'KOTAK',
      institutionName: 'Kotak Mahindra Bank',
      lastFourDigits: '6789',
    });

    const updated = await getAccount(db, bank.id);
    expect(updated?.institutionCode).toBe('KOTAK');
    expect(updated?.institutionName).toBe('Kotak Mahindra Bank');
    expect(updated?.lastFourDigits).toBe('6789');
  });

  it('8-11. manages shared default account lifecycle across set, archive, restore, and invalid inputs', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);

    const bankA = await createAccount(db, {
      name: 'Bank A',
      type: 'bank',
      openingBalancePaise: 0,
      institutionCode: 'PNB',
      institutionName: 'Punjab National Bank',
    });
    const bankB = await createAccount(db, {
      name: 'Bank B',
      type: 'bank',
      openingBalancePaise: 0,
      institutionCode: 'BOB',
      institutionName: 'Bank of Baroda',
    });

    await setDefaultAccount(db, bankA.id);
    expect((await getAppSettings(db)).defaultAccountId).toBe(bankA.id);

    // Archiving current default bank is rejected; switch default to bankB first
    await expect(archiveAccount(db, bankA.id, true)).rejects.toThrow(ValidationError);
    await setDefaultAccount(db, bankB.id);
    await archiveAccount(db, bankA.id, true);
    expect((await getAppSettings(db)).defaultAccountId).toBe(bankB.id);

    // Switch default to Cash before archiving the last active bank
    const cash = (await listAccounts(db)).find((item) => item.type === 'cash' && !item.isArchived)!;
    await setDefaultAccount(db, cash.id);
    await archiveAccount(db, bankB.id, true);
    expect((await getAccount(db, bankB.id))?.isArchived).toBe(true);
    expect((await getAppSettings(db)).defaultAccountId).toBe(cash.id);

    // Rejects archived and nonexistent default accounts
    await expect(setDefaultAccount(db, bankA.id)).rejects.toThrow(ValidationError);
    await expect(setDefaultAccount(db, 'does-not-exist')).rejects.toThrow(ValidationError);

    // Set bankB as default, then restore bankA -> bankB remains default
    await archiveAccount(db, bankB.id, false);
    await setDefaultAccount(db, bankB.id);
    await archiveAccount(db, bankA.id, false);
    expect((await getAppSettings(db)).defaultAccountId).toBe(bankB.id);
  });

  it('12-13. remembers separate last-used accounts per payment method and ignores invalid/archived ones', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);

    const cash = await createAccount(db, {
      name: 'Cash',
      type: 'cash',
      openingBalancePaise: 0,
    });
    const bank = await createAccount(db, {
      name: 'Canara',
      type: 'bank',
      openingBalancePaise: 0,
      institutionCode: 'CANARA',
      institutionName: 'Canara Bank',
    });
    const card = await createAccount(db, {
      name: 'HDFC Card',
      type: 'credit_card',
      openingBalancePaise: 0,
    });

    await setDefaultAccount(db, bank.id);

    await setLastUsedAccountForPaymentMethod(db, 'cash', cash.id);
    await setLastUsedAccountForPaymentMethod(db, 'upi', bank.id);
    await setLastUsedAccountForPaymentMethod(db, 'debit_card', bank.id);
    await setLastUsedAccountForPaymentMethod(db, 'credit_card', card.id);
    await setLastUsedAccountForPaymentMethod(db, 'bank_transfer', bank.id);

    // Must not overwrite defaultAccountId
    expect((await getAppSettings(db)).defaultAccountId).toBe(bank.id);

    const rememberedBeforeArchive = await getLastUsedAccountsByPaymentMethod(db);
    expect(rememberedBeforeArchive.cash).toBe(cash.id);
    expect(rememberedBeforeArchive.upi).toBe(bank.id);
    expect(rememberedBeforeArchive.credit_card).toBe(card.id);

    // Incompatible account for payment method is rejected on write
    await expect(setLastUsedAccountForPaymentMethod(db, 'upi', card.id)).rejects.toThrow(
      ValidationError,
    );
    await expect(setLastUsedAccountForPaymentMethod(db, 'credit_card', bank.id)).rejects.toThrow(
      ValidationError,
    );

    // Archiving an account causes remembered getter to return null without touching others
    await archiveAccount(db, cash.id, true);
    expect((await getLastUsedAccountsByPaymentMethod(db)).cash).toBeNull();

    // Corrupted/nonexistent ID in app_settings also returns null
    await db.run(
      "INSERT OR REPLACE INTO app_settings (key, value) VALUES ('last_used_account_debit_card', 'missing-acc')",
    );
    const allRemembered = await getLastUsedAccountsByPaymentMethod(db);
    expect(allRemembered).toEqual({
      cash: null,
      upi: bank.id,
      debit_card: null,
      credit_card: card.id,
      bank_transfer: bank.id,
    });
  });

  it('14-15. opening balance edits do not create income/expense transactions and keep balances accurate', async () => {
    const db = await createSqlJsClient();
    await migrate(db);

    const bank = await createAccount(db, {
      name: 'Union Bank',
      type: 'bank',
      openingBalancePaise: 100_000,
      institutionCode: 'UNION',
      institutionName: 'Union Bank of India',
    });
    const food = await createCategory(db, {
      name: 'Food',
      kind: 'expense',
      icon: 'food',
      color: '#ff9800',
    });
    await createTransaction(db, {
      type: 'expense',
      amountPaise: 25_000,
      accountId: bank.id,
      categoryId: food.id,
      paymentMethod: 'upi',
      localDate: '2026-11-20',
    });

    const txCountBefore = (await listTransactions(db)).length;
    await updateAccount(db, bank.id, {
      name: 'Union Bank',
      openingBalancePaise: 150_000,
    });

    const txsAfter = await listTransactions(db);
    expect(txsAfter).toHaveLength(txCountBefore);

    const updatedBank = (await getAccount(db, bank.id))!;
    expect(computeAccountBalance(updatedBank, txsAfter, [])).toBe(125_000);
  });
});
