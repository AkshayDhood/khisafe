import { beforeEach, describe, expect, it } from '@jest/globals';
import type { DbClient } from '../src/core/database/connection/adapter';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import {
  archiveAccount,
  createAccount,
  deleteAccount,
  listAccounts,
  repairAccountAndCreditCardDefaults,
} from '../src/core/database/repositories/accounts';
import { listCategories } from '../src/core/database/repositories/categories';
import {
  getAppSettings,
  setDefaultAccount,
  setDefaultCreditCard,
} from '../src/core/database/repositories/settings';
import { createTransaction, getTransaction } from '../src/core/database/repositories/transactions';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import {
  completeBankAccountOnboarding,
  skipBankAccountOnboarding,
} from '../src/features/onboarding/services/bankOnboardingService';
import {
  completeCreditCardOnboarding,
  skipCreditCardOnboarding,
} from '../src/features/onboarding/services/creditCardOnboardingService';
import { resolveAccountForPaymentMethod } from '../src/features/transactions/utils/transactionDefaults';
import { createBackup, parseAndValidateBackup, restoreBackup } from '../src/services/backup/backup';
import { toLocalDateString } from '../src/shared/utils/dates';

describe('Mandatory Default Account and Default Credit Card', () => {
  let db: DbClient;

  beforeEach(async () => {
    db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
  });

  it('1 & 2. creates generic Default Bank Account and generic Default Credit Card when skipped on fresh install', async () => {
    await skipBankAccountOnboarding(db);
    await skipCreditCardOnboarding(db);

    const accounts = await listAccounts(db);
    const settings = await getAppSettings(db);

    const genericBank = accounts.find((a) => a.type === 'bank' && a.name === 'Bank Account');
    const genericCard = accounts.find((a) => a.type === 'credit_card' && a.name === 'Credit Card');
    expect(genericBank).toBeDefined();
    expect(genericCard).toBeDefined();
    expect(settings.defaultAccountId).toBe(genericBank!.id);
    expect(settings.defaultCreditCardId).toBe(genericCard!.id);
  });

  it('3 & 4. handles single and multiple bank accounts during onboarding', async () => {
    const single = await completeBankAccountOnboarding(db, {
      entries: [{ institutionCode: 'HDFC', openingBalancePaise: 10_000 }],
    });
    expect(single.defaultAccountId).toBe(single.accounts[0]!.id);
    expect((await getAppSettings(db)).defaultAccountId).toBe(single.accounts[0]!.id);

    const db2 = await createSqlJsClient();
    await migrate(db2);
    await seedIfEmpty(db2);
    const multi = await completeBankAccountOnboarding(db2, {
      entries: [
        { institutionCode: 'HDFC', openingBalancePaise: 10_000 },
        { institutionCode: 'ICICI', openingBalancePaise: 20_000 },
      ],
      defaultInstitutionCode: 'ICICI',
    });
    expect(multi.defaultAccountId).toBe(multi.accounts[1]!.id);
    expect((await getAppSettings(db2)).defaultAccountId).toBe(multi.accounts[1]!.id);
  });

  it('5 & 6. handles single and multiple credit cards during onboarding', async () => {
    await skipBankAccountOnboarding(db);
    const single = await completeCreditCardOnboarding(db, [
      {
        name: 'Regalia',
        openingBalancePaise: 0,
        creditLimitPaise: 500_000,
        lastFourDigits: '1234',
      },
    ]);
    expect((await getAppSettings(db)).defaultCreditCardId).toBe(single[0]!.id);

    const db2 = await createSqlJsClient();
    await migrate(db2);
    await seedIfEmpty(db2);
    await skipBankAccountOnboarding(db2);
    const multi = await completeCreditCardOnboarding(
      db2,
      [
        { name: 'Card A', openingBalancePaise: 0, creditLimitPaise: null, lastFourDigits: '1111' },
        { name: 'Card B', openingBalancePaise: 0, creditLimitPaise: null, lastFourDigits: '2222' },
      ],
      1,
    );
    expect((await getAppSettings(db2)).defaultCreditCardId).toBe(multi[1]!.id);
  });

  it('7 & 8. updates transaction defaults when changing default account or credit card without modifying historical transactions', async () => {
    const bankA = await createAccount(db, { name: 'Bank A', type: 'bank', openingBalancePaise: 0 });
    const bankB = await createAccount(db, { name: 'Bank B', type: 'bank', openingBalancePaise: 0 });
    const cardA = await createAccount(db, {
      name: 'Card A',
      type: 'credit_card',
      openingBalancePaise: 0,
    });
    const cardB = await createAccount(db, {
      name: 'Card B',
      type: 'credit_card',
      openingBalancePaise: 0,
    });

    await setDefaultAccount(db, bankA.id);
    await setDefaultCreditCard(db, cardA.id);

    const expenseCat = (await listCategories(db)).find((c) => c.kind === 'expense')!;
    const historicalTx = await createTransaction(db, {
      type: 'expense',
      amountPaise: 5_000,
      accountId: bankA.id,
      categoryId: expenseCat.id,
      paymentMethod: 'upi',
      localDate: toLocalDateString(),
    });

    await setDefaultAccount(db, bankB.id);
    await setDefaultCreditCard(db, cardB.id);

    const accounts = await listAccounts(db);
    expect(
      resolveAccountForPaymentMethod({
        accounts,
        transactionType: 'expense',
        paymentMethod: 'upi',
        defaultAccountId: bankB.id,
        defaultCreditCardId: cardB.id,
      }),
    ).toBe(bankB.id);
    expect(
      resolveAccountForPaymentMethod({
        accounts,
        transactionType: 'expense',
        paymentMethod: 'credit_card',
        defaultAccountId: bankB.id,
        defaultCreditCardId: cardB.id,
      }),
    ).toBe(cardB.id);

    // Historical transaction remains unchanged
    expect((await getTransaction(db, historicalTx.id))?.accountId).toBe(bankA.id);
  });

  it('9, 10, 11, 12, 13. enforces deletion and archiving restrictions for defaults and last remaining account/card', async () => {
    const bank1 = await createAccount(db, { name: 'Bank 1', type: 'bank', openingBalancePaise: 0 });
    const bank2 = await createAccount(db, { name: 'Bank 2', type: 'bank', openingBalancePaise: 0 });
    const card1 = await createAccount(db, {
      name: 'Card 1',
      type: 'credit_card',
      openingBalancePaise: 0,
    });
    const card2 = await createAccount(db, {
      name: 'Card 2',
      type: 'credit_card',
      openingBalancePaise: 0,
    });

    await setDefaultAccount(db, bank1.id);
    await setDefaultCreditCard(db, card1.id);

    // Default account and default credit card cannot be deleted or archived
    await expect(deleteAccount(db, bank1.id)).rejects.toThrow('Default account cannot be deleted');
    await expect(deleteAccount(db, card1.id)).rejects.toThrow(
      'Default credit card cannot be deleted',
    );
    await expect(archiveAccount(db, bank1.id, true)).rejects.toThrow(
      'Default account cannot be archived',
    );
    await expect(archiveAccount(db, card1.id, true)).rejects.toThrow(
      'Default credit card cannot be archived',
    );

    // Non-default account and credit card can be deleted when another exists
    await deleteAccount(db, bank2.id);
    await deleteAccount(db, card2.id);
    expect((await getAppSettings(db)).defaultAccountId).toBe(bank1.id);
    expect((await getAppSettings(db)).defaultCreditCardId).toBe(card1.id);

    // Last remaining credit card cannot be deleted even if default_credit_card_id were cleared
    await db.run("UPDATE app_settings SET value = '' WHERE key = 'default_credit_card_id'");
    await expect(deleteAccount(db, card1.id)).rejects.toThrow(
      'At least one credit card must exist.',
    );

    // Last remaining non-card account cannot be deleted
    const cash = (await listAccounts(db)).find((a) => a.type === 'cash')!;
    await db.run('UPDATE accounts SET is_archived = 1 WHERE id = ?', [cash.id]);
    await db.run("UPDATE app_settings SET value = '' WHERE key = 'default_account_id'");
    await expect(deleteAccount(db, bank1.id)).rejects.toThrow('At least one account must exist.');
  });

  it('14. repairs missing or invalid defaults safely without creating duplicates', async () => {
    await db.run("UPDATE app_settings SET value = 'non-existent' WHERE key = 'default_account_id'");
    await db.run(
      "UPDATE app_settings SET value = 'non-existent' WHERE key = 'default_credit_card_id'",
    );

    const first = await repairAccountAndCreditCardDefaults(db, { createMissingFallbacks: true });
    expect(first.repairedAccount).toBe(true);
    expect(first.repairedCreditCard).toBe(true);

    const second = await repairAccountAndCreditCardDefaults(db, { createMissingFallbacks: true });
    expect(second.createdAccount).toBe(false);
    expect(second.createdCreditCard).toBe(false);
    expect(
      (await listAccounts(db)).filter((a) => a.type === 'credit_card' && a.name === 'Credit Card'),
    ).toHaveLength(1);
  });

  it('16. preserves both defaultAccountId and defaultCreditCardId across backup and restore', async () => {
    const bank = await createAccount(db, { name: 'HDFC', type: 'bank', openingBalancePaise: 0 });
    const card = await createAccount(db, {
      name: 'Regalia',
      type: 'credit_card',
      openingBalancePaise: 0,
    });
    await setDefaultAccount(db, bank.id);
    await setDefaultCreditCard(db, card.id);

    const backupJson = JSON.stringify(await createBackup(db));
    const targetDb = await createSqlJsClient();
    await migrate(targetDb);
    await seedIfEmpty(targetDb);
    await restoreBackup(targetDb, parseAndValidateBackup(backupJson));

    const restoredSettings = await getAppSettings(targetDb);
    expect(restoredSettings.defaultAccountId).toBe(bank.id);
    expect(restoredSettings.defaultCreditCardId).toBe(card.id);
  });

  it('17. handles concurrent/repeated default changes atomically with exactly one default each', async () => {
    const bankA = await createAccount(db, { name: 'Bank A', type: 'bank', openingBalancePaise: 0 });
    const bankB = await createAccount(db, { name: 'Bank B', type: 'bank', openingBalancePaise: 0 });
    const cardA = await createAccount(db, {
      name: 'Card A',
      type: 'credit_card',
      openingBalancePaise: 0,
    });
    const cardB = await createAccount(db, {
      name: 'Card B',
      type: 'credit_card',
      openingBalancePaise: 0,
    });

    await Promise.all([
      setDefaultAccount(db, bankA.id),
      setDefaultAccount(db, bankB.id),
      setDefaultCreditCard(db, cardA.id),
      setDefaultCreditCard(db, cardB.id),
    ]);

    const settings = await getAppSettings(db);
    expect([bankA.id, bankB.id]).toContain(settings.defaultAccountId);
    expect([cardA.id, cardB.id]).toContain(settings.defaultCreditCardId);
  });
});
