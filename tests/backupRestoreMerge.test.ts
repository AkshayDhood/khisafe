import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import type { DbClient } from '../src/core/database/connection/adapter';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import * as notifyModule from '../src/core/database/initialization/notify';
import * as databaseReadiness from '../src/core/database/connection/databaseReadiness';
import { clearFinancialData } from '../src/core/database/repositories/clearData';
import {
  isInvestmentPendingSyncNeeded,
  markInvestmentPendingSynced,
} from '../src/core/database/repositories/investments';
import {
  addRecurringDepositInstalment,
  createAccount,
  createCategory,
  createCustomSmsRule,
  createFixedDeposit,
  createMutualFund,
  createRecurringDeposit,
  createTransaction,
  getAppSettings,
  getFixedDeposit,
  getOverallMonthlyBudget,
  listAccounts,
  listBudgets,
  listCategories,
  listCustomSmsRules,
  listFixedDeposits,
  listMutualFundValuations,
  listPendingSmsTransactions,
  listRecurringDepositTransactions,
  listTransactions,
  reinvestFixedDeposit,
  saveMonthlyBudget,
  setCustomSmsRulesEnabled,
  setHideAmounts,
  setNotificationTime,
  setNotificationsEnabled,
  setSetting,
  setSmsAutoAddTransactionsEnabled,
  setSmsDetectionEnabled,
  setThemeMode,
  updateAccount,
  updateMutualFundValuation,
} from '../src/core/database/repositories';
import {
  ensureVaultKeyInitialized,
  getActiveVaultKeyMetadata,
  getVaultItemWithDecryptedFields,
  getVaultSessionState,
  getVaultSetting,
  insertVaultCategory,
  isVaultExplicitlyLocked,
  listVaultCategories,
  listVaultItems,
  lockVault,
  resetVaultCipherDriver,
  resetVaultSessionState,
  saveVaultItemWithFields,
  setVaultCipherDriver,
  setVaultSetting,
  unlockVault,
} from '../src/core/vault';
import { listVaultItemDataForItem } from '../src/core/vault/repositories/vaultItemDataRepository';
import {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  BACKUP_VERSION_V1,
  PostCommitCleanupError,
  createBackup,
  parseAndValidateBackup,
  restoreBackup,
  restorePortableBackupWithVaultReset,
  type BackupPayload,
} from '../src/services/backup/backup';
import { softwareResetVault, softwareVaultDriver } from './mocks/softwareVaultCipher';

function clonePayload(payload: BackupPayload): BackupPayload {
  return JSON.parse(JSON.stringify(payload)) as BackupPayload;
}

describe('C3 Safe Backup Merge Restore', () => {
  let db: DbClient;

  beforeEach(async () => {
    db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    softwareResetVault();
    resetVaultCipherDriver();
    setVaultCipherDriver(softwareVaultDriver);
    resetVaultSessionState('not_initialized');
  });

  afterEach(() => {
    softwareResetVault();
    resetVaultCipherDriver();
    setVaultCipherDriver(softwareVaultDriver);
    resetVaultSessionState('not_initialized');
    jest.restoreAllMocks();
  });

  it('1-4. updates matched IDs, inserts backup-only IDs, preserves local-only IDs, and prevents duplicates', async () => {
    const sharedAccount = await createAccount(db, {
      name: 'Shared Bank',
      type: 'bank',
      openingBalancePaise: 10000,
    });
    const sharedCategory = await createCategory(db, {
      name: 'Travel',
      kind: 'expense',
      icon: 'travel',
      color: '#112233',
    });
    const sharedTx = await createTransaction(db, {
      type: 'expense',
      amountPaise: 5000,
      accountId: sharedAccount.id,
      categoryId: sharedCategory.id,
      paymentMethod: 'upi',
      localDate: '2026-11-10',
      note: 'Original Note',
    });
    const backup = clonePayload(await createBackup(db));

    // Mutate backup copy so shared records have updated values and add a backup-only account & tx
    const backupAcc = backup.data.accounts.find((a) => a.id === sharedAccount.id)!;
    backupAcc.name = 'Shared Bank Updated';
    const backupTx = backup.data.transactions.find((t) => t.id === sharedTx.id)!;
    backupTx.note = 'Updated From Backup';
    backupTx.amount_paise = 7500;
    backup.data.accounts.push({
      id: 'acc-backup-only',
      name: 'Shared Bank Updated', // Same name, distinct ID -> must NOT deduplicate by name
      type: 'bank',
      opening_balance_paise: 25000,
      credit_limit_paise: null,
      is_archived: 0,
      created_at: '2026-11-15T00:00:00.000Z',
      updated_at: '2026-11-15T00:00:00.000Z',
    });
    backup.data.transactions.push({
      id: 'tx-backup-only',
      type: 'income',
      amount_paise: 9000,
      category_id: sharedCategory.id,
      account_id: 'acc-backup-only',
      counterparty_account_id: null,
      payment_method: 'cash',
      local_date: '2026-11-15',
      note: 'Backup Only Tx',
      merchant: null,
      loan_id: null,
      linked_transaction_id: null,
      sms_fingerprint: null,
      sms_reference_hash: null,
      source_fingerprint: null,
      reference_hmac: null,
      dedupe_key: null,
      created_at: '2026-11-15T00:00:00.000Z',
      updated_at: '2026-11-15T00:00:00.000Z',
    });

    // Update local shared account & add local-only records absent from backup
    await updateAccount(db, sharedAccount.id, {
      name: 'Local Edited Name',
      openingBalancePaise: 10000,
    });
    const localOnlyAccount = await createAccount(db, {
      name: 'Local Only Wallet',
      type: 'cash',
      openingBalancePaise: 4000,
    });
    const localOnlyTx = await createTransaction(db, {
      type: 'expense',
      amountPaise: 1200,
      accountId: localOnlyAccount.id,
      categoryId: sharedCategory.id,
      paymentMethod: 'cash',
      localDate: '2026-11-18',
      note: 'Local Only Tx',
    });

    await restoreBackup(db, parseAndValidateBackup(JSON.stringify(backup)));
    // Restore same backup again to verify zero duplicates
    await restoreBackup(db, parseAndValidateBackup(JSON.stringify(backup)));

    const accountsAfter = await listAccounts(db);
    expect(accountsAfter.find((a) => a.id === sharedAccount.id)?.name).toBe('Shared Bank Updated');
    expect(accountsAfter.find((a) => a.id === 'acc-backup-only')?.name).toBe('Shared Bank Updated');
    expect(accountsAfter.find((a) => a.id === localOnlyAccount.id)?.name).toBe('Local Only Wallet');
    expect(accountsAfter.filter((a) => a.id === sharedAccount.id)).toHaveLength(1);

    const txAfter = await listTransactions(db);
    const mergedSharedTx = txAfter.find((t) => t.id === sharedTx.id);
    expect(mergedSharedTx?.note).toBe('Updated From Backup');
    expect(mergedSharedTx?.amountPaise).toBe(7500);
    expect(txAfter.some((t) => t.id === 'tx-backup-only')).toBe(true);
    expect(txAfter.some((t) => t.id === localOnlyTx.id)).toBe(true);
    expect(txAfter.filter((t) => t.id === sharedTx.id)).toHaveLength(1);
  });

  it('5. rejects duplicate IDs in backup before any database mutation', async () => {
    const account = (await listAccounts(db))[0]!;
    const backup = clonePayload(await createBackup(db));
    const localOnly = await createAccount(db, {
      name: 'Keep Untouched',
      type: 'cash',
      openingBalancePaise: 100,
    });

    backup.data.accounts.push({ ...backup.data.accounts[0]! }); // Duplicate account ID
    await expect(restoreBackup(db, backup)).rejects.toThrow(/duplicate account ID/i);

    const accounts = await listAccounts(db);
    expect(accounts.some((a) => a.id === localOnly.id)).toBe(true);
    expect(accounts.some((a) => a.id === account.id)).toBe(true);
  });

  it('6-7. merges transactions with linked_transaction_id in any array order and restores explicit null links', async () => {
    const cash = (await listAccounts(db)).find((account) => account.type === 'cash')!;
    const bank = await createAccount(db, {
      name: 'Bank',
      type: 'bank',
      openingBalancePaise: 0,
    });
    const cat = (await listCategories(db, 'expense'))[0]!;

    // Existing local transactions with a link that backup later clears to null
    const existingExp = await createTransaction(db, {
      type: 'expense',
      amountPaise: 5000,
      accountId: bank.id,
      categoryId: cat.id,
      localDate: '2026-11-01',
      note: 'Original Expense',
    });
    const existingRefund = await createTransaction(db, {
      type: 'refund',
      amountPaise: 1000,
      accountId: bank.id,
      categoryId: cat.id,
      localDate: '2026-11-02',
      linkedTransactionId: existingExp.id,
    });
    const localLinked = await createTransaction(db, {
      type: 'refund',
      amountPaise: 500,
      accountId: cash.id,
      categoryId: cat.id,
      localDate: '2026-11-03',
      linkedTransactionId: existingExp.id,
    });

    const backup = clonePayload(await createBackup(db));
    // Remove localLinked from backup (must stay preserved!), explicitly clear existingRefund.linked_transaction_id = null
    backup.data.transactions = backup.data.transactions.filter((t) => t.id !== localLinked.id);
    const bRefund = backup.data.transactions.find((t) => t.id === existingRefund.id)!;
    bRefund.linked_transaction_id = null;

    // Add mutually/forward-linked transactions where child precedes parent in backup array
    backup.data.transactions.unshift(
      {
        id: 'tx-link-first',
        type: 'transfer',
        amount_paise: 3000,
        category_id: null,
        account_id: bank.id,
        counterparty_account_id: cash.id,
        payment_method: 'bank_transfer',
        local_date: '2026-11-05',
        note: 'Out',
        merchant: null,
        loan_id: null,
        linked_transaction_id: 'tx-link-second',
        sms_fingerprint: null,
        sms_reference_hash: null,
        source_fingerprint: null,
        reference_hmac: null,
        dedupe_key: null,
        created_at: '2026-11-05T00:00:00.000Z',
        updated_at: '2026-11-05T00:00:00.000Z',
      },
      {
        id: 'tx-link-second',
        type: 'transfer',
        amount_paise: 3000,
        category_id: null,
        account_id: cash.id,
        counterparty_account_id: bank.id,
        payment_method: 'bank_transfer',
        local_date: '2026-11-05',
        note: 'In',
        merchant: null,
        loan_id: null,
        linked_transaction_id: 'tx-link-first',
        sms_fingerprint: null,
        sms_reference_hash: null,
        source_fingerprint: null,
        reference_hmac: null,
        dedupe_key: null,
        created_at: '2026-11-05T00:00:00.000Z',
        updated_at: '2026-11-05T00:00:00.000Z',
      },
    );

    await restoreBackup(db, parseAndValidateBackup(JSON.stringify(backup)));

    const txs = await listTransactions(db);
    expect(txs.find((t) => t.id === 'tx-link-first')?.linkedTransactionId).toBe('tx-link-second');
    expect(txs.find((t) => t.id === 'tx-link-second')?.linkedTransactionId).toBe('tx-link-first');
    expect(txs.find((t) => t.id === existingRefund.id)?.linkedTransactionId).toBeNull();
    expect(txs.find((t) => t.id === localLinked.id)?.linkedTransactionId).toBe(existingExp.id);
  });

  it('8. preserves fixed deposit reinvestment references and local-only fixed deposits', async () => {
    const srcFd = await createFixedDeposit(db, {
      bankName: 'HDFC FD',
      principalPaise: 100_000,
      interestRate: 7.1,
      startDate: '2024-01-01',
      tenure: { years: 1, months: 0, days: 0 },
      maturityDate: '2025-01-01',
      payoutType: 'cumulative',
      compoundingFrequency: 'quarterly',
    });
    const { created: nextDeposit } = await reinvestFixedDeposit(
      db,
      srcFd.id,
      {
        bankName: 'HDFC FD 2',
        principalPaise: 100_000,
        interestRate: 7.4,
        startDate: '2025-01-01',
        tenure: { years: 1, months: 0, days: 0 },
        maturityDate: '2026-01-01',
        payoutType: 'cumulative',
        compoundingFrequency: 'quarterly',
      },
      '2025-01-01',
    );
    const backup = clonePayload(await createBackup(db));
    // Reverse order of fixed deposits in backup to test deferred/two-pass references
    backup.data.fixed_deposits = [...(backup.data.fixed_deposits ?? [])].reverse();

    const destDb = await createSqlJsClient();
    await migrate(destDb);
    await seedIfEmpty(destDb);
    const localFd = await createFixedDeposit(destDb, {
      bankName: 'Local SBI FD',
      principalPaise: 50_000,
      interestRate: 6.5,
      startDate: '2025-02-01',
      tenure: { years: 1, months: 0, days: 0 },
      maturityDate: '2026-02-01',
      payoutType: 'cumulative',
      compoundingFrequency: 'quarterly',
    });

    await restoreBackup(destDb, parseAndValidateBackup(JSON.stringify(backup)));

    const restoredSrc = await getFixedDeposit(destDb, srcFd.id);
    const restoredNext = await getFixedDeposit(destDb, nextDeposit.id);
    expect(restoredSrc?.reinvestedToId).toBe(nextDeposit.id);
    expect(restoredNext?.reinvestedFromId).toBe(srcFd.id);
    expect((await listFixedDeposits(destDb)).some((fd) => fd.id === localFd.id)).toBe(true);
  });

  it('9. handles monthly_budgets UNIQUE(category_id, year_month) with differing IDs while preserving local-only months', async () => {
    const category = (await listCategories(db, 'expense'))[0]!;
    await saveMonthlyBudget(db, {
      yearMonth: '2026-10',
      overallAmountPaise: null,
      categoryBudgets: [{ categoryId: category.id, amountPaise: 10_000 }],
    });
    await saveMonthlyBudget(db, {
      yearMonth: '2026-11',
      overallAmountPaise: null,
      categoryBudgets: [{ categoryId: category.id, amountPaise: 20_000 }],
    });
    const localOctId = (await listBudgets(db, '2026-10'))[0]!.id;

    // Backup targets same (category.id, '2026-10') using a DIFFERENT budget row id
    const backup = clonePayload(await createBackup(db));
    backup.data.monthly_budgets = [
      {
        id: 'budget-different-id',
        category_id: category.id,
        year_month: '2026-10',
        amount_paise: 35_000,
        created_at: '2026-10-01T00:00:00.000Z',
        updated_at: '2026-10-05T00:00:00.000Z',
      },
    ];

    await restoreBackup(db, parseAndValidateBackup(JSON.stringify(backup)));

    const oct = await listBudgets(db, '2026-10');
    const nov = await listBudgets(db, '2026-11');
    expect(oct).toHaveLength(1);
    expect(oct[0]!.id).toBe(localOctId); // Preserved existing PK
    expect(oct[0]!.amountPaise).toBe(35_000);
    expect(nov).toHaveLength(1);
    expect(nov[0]!.amountPaise).toBe(20_000);
  });

  it('10-11. resolves seeded Vault category UUID collisions, case-insensitive name matches, and rename conflicts without violating UNIQUE', async () => {
    // Source DB
    await ensureVaultKeyInitialized(db);
    const sourcePersonal = (await listVaultCategories(db)).find(
      (c) => c.name.toLowerCase() === 'personal',
    )!;
    const sourceCustom = await insertVaultCategory(db, 'Travel Docs');
    const sourceWork = (await listVaultCategories(db)).find(
      (c) => c.name.toLowerCase() === 'work',
    )!;
    const itemPersonal = await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Personal Secret', categoryId: sourcePersonal.id },
      { content: 'p-secret' },
    );
    const itemRenamedConflict = await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Moved To Work', categoryId: sourceCustom.id },
      { content: 'w-secret' },
    );
    const backup = clonePayload(await createBackup(db));
    // Simulate backup using lowercase 'personal' and renaming sourceCustom -> 'RenameTarget' while destDb owns 'RenameTarget' under another UUID
    const backupPersonal = backup.data.vault_categories!.find((c) => c.id === sourcePersonal.id)!;
    backupPersonal.name = 'personal';
    const backupCustom = backup.data.vault_categories!.find((c) => c.id === sourceCustom.id)!;
    backupCustom.name = 'RenameTarget';
    void sourceWork;

    // Destination DB seeded independently (different UUIDs for Personal & Work + existing category with sourceCustom.id renamed differently)
    const destDb = await createSqlJsClient();
    await migrate(destDb);
    await seedIfEmpty(destDb);
    softwareResetVault();
    resetVaultSessionState('not_initialized');
    await ensureVaultKeyInitialized(destDb);

    const destCats = await listVaultCategories(destDb);
    const destPersonal = destCats.find((c) => c.name === 'Personal')!;
    const destRenameTarget = await insertVaultCategory(destDb, 'RenameTarget');
    expect(destPersonal.id).not.toBe(sourcePersonal.id);

    // Local DB also holds sourceCustom.id under a different name ('Archive') with a local item, plus a local-only category
    await insertVaultCategory(destDb, 'Archive', sourceCustom.id);
    const localOnlyCat = await insertVaultCategory(destDb, 'Local Only Vault Cat');
    await saveVaultItemWithFields(
      destDb,
      { type: 'NOTE', title: 'Local Archive Item', categoryId: sourceCustom.id },
      { content: 'archive-local' },
    );

    await restoreBackup(destDb, parseAndValidateBackup(JSON.stringify(backup)));

    const itemsAfter = await listVaultItems(destDb, {});
    expect(itemsAfter.find((i) => i.id === itemPersonal.id)?.categoryId).toBe(destPersonal.id);
    // Rename conflict: itemRenamedConflict mapped safely to destRenameTarget without breaking Archive's local reference or UNIQUE(name)
    expect(itemsAfter.find((i) => i.id === itemRenamedConflict.id)?.categoryId).toBe(
      destRenameTarget.id,
    );
    expect(itemsAfter.find((i) => i.title === 'Local Archive Item')?.categoryId).toBe(
      sourceCustom.id,
    );
    const catsAfter = await listVaultCategories(destDb);
    expect(catsAfter.some((c) => c.id === localOnlyCat.id)).toBe(true);
    expect(catsAfter.some((c) => c.id === sourceCustom.id && c.name === 'Archive')).toBe(true);
  });

  it('12-16. updates parent records without ON DELETE CASCADE child loss, syncs matched item fields, preserves local-only Vault items and existing DEK', async () => {
    // Prepare destination DB with RD, MF, Vault items, and valid DEK
    await ensureVaultKeyInitialized(db);
    const destKeyBefore = await getActiveVaultKeyMetadata(db);

    const rd = await createRecurringDeposit(db, {
      bankName: 'Axis RD',
      instalmentPaise: 5000,
      instalmentFrequency: 'monthly',
      interestRate: 7.0,
      startDate: '2025-01-01',
      tenure: { years: 1, months: 0, days: 0 },
      maturityDate: '2026-01-01',
      compoundingFrequency: 'quarterly',
      notificationsEnabled: true,
    });
    const mf = await createMutualFund(
      db,
      {
        name: 'Nifty Index',
        category: 'index_fund',
        investmentType: 'lumpsum',
        startDate: '2025-01-01',
        amountPaise: 20_000,
      },
      '2025-01-01',
    );
    const sharedItem = await saveVaultItemWithFields(
      db,
      { type: 'PASSWORD', title: 'Shared Vault Login', categoryId: null },
      { username: 'old-user', password: 'old-password', url: 'https://stale.example' },
    );
    const localOnlyVaultItem = await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Local Only Vault Secret', categoryId: null },
      { content: 'local-only-ciphertext' },
    );

    const beforeFieldRow = (await listVaultItemDataForItem(db, sharedItem.id)).find(
      (r) => r.fieldKey === 'password',
    )!;

    // Build backup containing matched RD, MF, and sharedItem (removing 'url', updating 'password') BEFORE adding extra local children
    const backup = clonePayload(await createBackup(db));
    backup.data.vault_items_portable = backup.data.vault_items_portable!.filter(
      (i) => i.id !== localOnlyVaultItem.id,
    );
    const portableShared = backup.data.vault_items_portable!.find((i) => i.id === sharedItem.id)!;
    portableShared.title = 'Shared Vault Login Updated';
    portableShared.fields = { username: 'new-user', password: 'new-password' };

    // Add local-only children after backup snapshot (must NOT be cascade-deleted when parent updates!)
    await addRecurringDepositInstalment(
      db,
      rd.id,
      { amountPaise: 5000, localDate: '2025-02-01' },
      '2025-02-01',
    );
    await updateMutualFundValuation(db, mf.id, 25_000, '2025-02-01');

    // Update parent fields in backup
    backup.data.recurring_deposits![0]!.notes = 'Updated RD Note';
    backup.data.mutual_funds![0]!.notes = 'Updated MF Note';

    await restoreBackup(db, parseAndValidateBackup(JSON.stringify(backup)));

    // Parents updated & child rows preserved (no ON DELETE CASCADE wipe!)
    expect(await listRecurringDepositTransactions(db)).toHaveLength(13);
    expect(await listMutualFundValuations(db, mf.id)).toHaveLength(2);

    // Matched Vault item updated, stale 'url' removed, existing field row ID preserved, local-only Vault item intact
    const decryptedShared = await getVaultItemWithDecryptedFields(db, sharedItem.id);
    expect(decryptedShared?.item.title).toBe('Shared Vault Login Updated');
    expect(decryptedShared?.fields).toEqual({
      username: 'new-user',
      password: 'new-password',
    });
    const afterFieldRows = await listVaultItemDataForItem(db, sharedItem.id);
    expect(afterFieldRows.find((r) => r.fieldKey === 'password')?.id).toBe(beforeFieldRow.id);
    expect(afterFieldRows.some((r) => r.fieldKey === 'url')).toBe(false);

    const decryptedLocalOnly = await getVaultItemWithDecryptedFields(db, localOnlyVaultItem.id);
    expect(decryptedLocalOnly?.fields.content).toBe('local-only-ciphertext');

    // Destination DEK unchanged
    expect(await getActiveVaultKeyMetadata(db)).toEqual(destKeyBefore);
  });

  it('17-20. handles fresh destination Vault, blocks invalidated key, allows empty V2 Vault merge during recovery_required, and respects explicit lock', async () => {
    await ensureVaultKeyInitialized(db);
    const saved = await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Imported Secret', categoryId: null },
      { content: 'fresh-import' },
    );
    const acc = (await listAccounts(db))[0]!;
    const cat = (await listCategories(db, 'expense'))[0]!;
    await createTransaction(db, {
      type: 'expense',
      amountPaise: 1500,
      accountId: acc.id,
      categoryId: cat.id,
      localDate: '2026-11-20',
      note: 'Finance Entry',
    });
    const fullV2 = parseAndValidateBackup(JSON.stringify(await createBackup(db)));
    const emptyVaultV2 = clonePayload(fullV2);
    emptyVaultV2.data.vault_categories = [];
    emptyVaultV2.data.vault_items_portable = [];
    emptyVaultV2.data.vault_settings = [];

    // 17. Fresh destination Vault import works
    const freshDb = await createSqlJsClient();
    await migrate(freshDb);
    await seedIfEmpty(freshDb);
    softwareResetVault();
    resetVaultSessionState('not_initialized');
    await restoreBackup(freshDb, fullV2);
    expect((await getVaultItemWithDecryptedFields(freshDb, saved.id))?.fields.content).toBe(
      'fresh-import',
    );

    // 18 & 19. Invalidated destination key blocks non-empty Vault backup, yet allows empty V2 Vault finance merge!
    await lockVault();
    setVaultCipherDriver({
      ...softwareVaultDriver,
      isVaultUnlocked: async () => false,
      unlockVaultCrypto: async () => {
        const err = new Error('Key invalidated') as Error & { code: string };
        err.code = 'VAULT_KEY_INVALIDATED';
        throw err;
      },
    });
    await expect(unlockVault(freshDb, { fromAuthentication: true })).rejects.toThrow();
    expect(getVaultSessionState()).toBe('recovery_required');

    await setVaultSetting(freshDb, 'birthday_notifications_enabled', '1');
    await expect(restoreBackup(freshDb, fullV2)).rejects.toThrow(
      /Vault recovery or authentication required/i,
    );

    // Empty V2 Vault backup skips Vault and merges finance cleanly without altering Vault settings/data
    await restoreBackup(freshDb, parseAndValidateBackup(JSON.stringify(emptyVaultV2)));
    expect(getVaultSessionState()).toBe('recovery_required');
    expect(await getVaultSetting(freshDb, 'birthday_notifications_enabled')).toBe('1');
    expect((await listVaultItems(freshDb, {})).some((i) => i.id === saved.id)).toBe(true);
    expect((await listTransactions(freshDb)).some((t) => t.note === 'Finance Entry')).toBe(true);

    // 20. Explicit Vault lock blocks Vault restore while allowing empty V2 finance merge
    setVaultCipherDriver(softwareVaultDriver);
    await lockVault();
    expect(isVaultExplicitlyLocked()).toBe(true);
    await expect(restoreBackup(freshDb, fullV2)).rejects.toThrow(/Vault is locked/i);
    await restoreBackup(freshDb, parseAndValidateBackup(JSON.stringify(emptyVaultV2)));
    expect(isVaultExplicitlyLocked()).toBe(true);
  });

  it('21-22. V1 finance-only merges finance and preserves Vault; V1 same-device Vault merges under dest DEK', async () => {
    // Local destination with existing Vault item & DEK
    await ensureVaultKeyInitialized(db);
    const localItem = await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Local Secret', categoryId: null },
      { content: 'keep-local' },
    );
    const acc = (await listAccounts(db))[0]!;
    const cat = (await listCategories(db, 'income'))[0]!;
    await createTransaction(db, {
      type: 'income',
      amountPaise: 5000,
      accountId: acc.id,
      categoryId: cat.id,
      localDate: '2026-11-10',
      note: 'Local Income',
    });

    // V1 finance-only backup
    const base = clonePayload(await createBackup(db));
    const v1FinanceOnly: BackupPayload = {
      ...base,
      version: BACKUP_VERSION_V1,
      data: {
        ...base.data,
        vault_items_portable: undefined,
        vault_categories: undefined,
        vault_settings: undefined,
        transactions: [
          {
            id: 'tx-v1-finance',
            type: 'expense',
            amount_paise: 1200,
            category_id: null,
            account_id: acc.id,
            counterparty_account_id: null,
            payment_method: 'cash',
            local_date: '2026-11-12',
            note: 'V1 Finance Merged',
            merchant: null,
            loan_id: null,
            linked_transaction_id: null,
            created_at: '2026-11-12T00:00:00.000Z',
            updated_at: '2026-11-12T00:00:00.000Z',
          },
        ],
      },
    };
    await restoreBackup(db, v1FinanceOnly);
    expect((await listTransactions(db)).map((t) => t.note).sort()).toEqual([
      'Local Income',
      'V1 Finance Merged',
    ]);
    expect((await getVaultItemWithDecryptedFields(db, localItem.id))?.fields.content).toBe(
      'keep-local',
    );

    // 22. V1 same-device Vault backup merges into existing destination Vault using dest DEK
    const v1VaultItem = await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'V1 Backup Secret', categoryId: null },
      { content: 'v1-decrypted' },
    );
    const keyMeta = (await getActiveVaultKeyMetadata(db))!;
    const v1FieldRow = (await listVaultItemDataForItem(db, v1VaultItem.id))[0]!;
    const v1ItemRow = await db.get<Record<string, unknown>>(
      'SELECT * FROM vault_items WHERE id = ?',
      [v1VaultItem.id],
    );
    // Remove v1VaultItem locally before merge to prove V1 restore re-inserts it while keeping localItem!
    await db.run('DELETE FROM vault_items WHERE id = ?', [v1VaultItem.id]);

    const v1WithVault: BackupPayload = {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION_V1,
      schemaVersion: 4,
      exportedAt: '2026-11-26T00:00:00.000Z',
      data: {
        ...base.data,
        vault_items_portable: undefined,
        vault_items: [v1ItemRow as never],
        vault_item_data: [
          {
            id: v1FieldRow.id,
            item_id: v1FieldRow.itemId,
            field_key: v1FieldRow.fieldKey,
            ciphertext: v1FieldRow.ciphertext,
            iv: v1FieldRow.iv,
            auth_tag: v1FieldRow.authTag,
            key_version: v1FieldRow.keyVersion,
            algorithm: v1FieldRow.algorithm,
            created_at: v1FieldRow.createdAt,
            updated_at: v1FieldRow.updatedAt,
          },
        ],
        vault_key_metadata: [
          {
            version: keyMeta.version,
            wrapped_dek: keyMeta.wrappedDek,
            wrapping_algorithm: keyMeta.wrappingAlgorithm,
            wrapping_iv: keyMeta.wrappingIv,
            wrapping_tag: keyMeta.wrappingTag,
            created_at: keyMeta.createdAt,
            status: keyMeta.status,
          },
        ],
      },
    };
    await restoreBackup(db, v1WithVault);
    expect((await getVaultItemWithDecryptedFields(db, localItem.id))?.fields.content).toBe(
      'keep-local',
    );
    expect((await getVaultItemWithDecryptedFields(db, v1VaultItem.id))?.fields.content).toBe(
      'v1-decrypted',
    );
  });

  it('23. C2 explicit recovery replaces unrecoverable Vault while merging finance data', async () => {
    const acc = (await listAccounts(db))[0]!;
    const cat = (await listCategories(db, 'expense'))[0]!;
    await ensureVaultKeyInitialized(db);
    const backupSecret = await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Recoverable Note', categoryId: null },
      { content: 'restored-after-reset' },
    );
    const v2Backup = parseAndValidateBackup(JSON.stringify(await createBackup(db)));

    // Add local-only finance record + local unrecoverable Vault item, then invalidate Vault KEK
    const localTx = await createTransaction(db, {
      type: 'expense',
      amountPaise: 9999,
      accountId: acc.id,
      categoryId: cat.id,
      localDate: '2026-11-25',
      note: 'Local Finance Survived Reset',
    });
    const lostItem = await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Lost Note', categoryId: null },
      { content: 'unrecoverable' },
    );
    await lockVault();
    setVaultCipherDriver({
      ...softwareVaultDriver,
      isVaultUnlocked: async () => false,
      unlockVaultCrypto: async () => {
        const err = new Error('Invalidated') as Error & { code: string };
        err.code = 'VAULT_KEY_INVALIDATED';
        throw err;
      },
    });
    await expect(unlockVault(db, { fromAuthentication: true })).rejects.toThrow();

    setVaultCipherDriver(softwareVaultDriver);
    await restorePortableBackupWithVaultReset(db, v2Backup, { confirmed: true });

    expect((await listVaultItems(db, {})).map((i) => i.id)).toEqual([backupSecret.id]);
    expect((await listVaultItems(db, {})).some((i) => i.id === lostItem.id)).toBe(false);
    expect((await getVaultItemWithDecryptedFields(db, backupSecret.id))?.fields.content).toBe(
      'restored-after-reset',
    );
    // Finance record missing from backup was preserved by merge!
    expect((await listTransactions(db)).some((t) => t.id === localTx.id)).toBe(true);
  });

  it('24-26. preserves device-local settings, merges overall budget settings, and excludes SMS runtime state from exports', async () => {
    const acc = (await listAccounts(db))[0]!;
    await setThemeMode(db, 'dark');
    await setHideAmounts(db, true);
    await setNotificationsEnabled(db, true);
    await setNotificationTime(db, '08:15');
    await setSetting(db, 'default_expense_account_id', acc.id);
    await setCustomSmsRulesEnabled(db, true);
    await setSmsDetectionEnabled(db, true);
    await setSmsAutoAddTransactionsEnabled(db, true);
    await setSetting(db, 'sms_last_received_at', '2026-11-26T10:00:00Z');
    await setSetting(db, 'sms_last_processing_status', 'parsed');
    await setSetting(db, 'sms_last_failure_reason', 'none');
    await setSetting(db, 'sms_auto_added_fingerprint:fp1', '1');
    await saveMonthlyBudget(db, {
      yearMonth: '2026-10',
      overallAmountPaise: 40_000,
      categoryBudgets: [],
    });
    await saveMonthlyBudget(db, {
      yearMonth: '2026-11',
      overallAmountPaise: 50_000,
      categoryBudgets: [],
    });

    const exported = await createBackup(db);
    const exportedKeys = exported.data.app_settings.map((s) => s.key);
    expect(exportedKeys).not.toContain('sms_detection_enabled');
    expect(exportedKeys).toContain('sms_auto_add_transactions_enabled');
    expect(exportedKeys).not.toContain('sms_last_received_at');
    expect(exportedKeys).not.toContain('sms_last_processing_status');
    expect(exportedKeys).not.toContain('sms_last_failure_reason');
    expect(exportedKeys).not.toContain('sms_auto_added_fingerprint:fp1');

    // Prepare backup that attempts to overwrite device-local settings & update 2026-11 overall budget
    const incoming = clonePayload(exported);
    incoming.data.app_settings = [
      { key: 'theme_mode', value: 'light' },
      { key: 'hide_amounts', value: '0' },
      { key: 'notifications_enabled', value: '0' },
      { key: 'notification_time', value: '22:00' },
      { key: 'default_expense_account_id', value: '' },
      { key: 'custom_sms_rules_enabled', value: '0' },
      { key: 'sms_detection_enabled', value: '0' },
      { key: 'sms_last_processing_status', value: 'overwritten' },
      { key: 'overall_monthly_budget_2026-11', value: '75000' },
      { key: 'overall_monthly_budget_2026-12', value: '80000' },
    ];

    await restoreBackup(db, parseAndValidateBackup(JSON.stringify(incoming)));

    const settingsAfter = await getAppSettings(db);
    expect(settingsAfter.themeMode).toBe('dark');
    expect(settingsAfter.hideAmounts).toBe(true);
    expect(settingsAfter.notificationsEnabled).toBe(true);
    expect(settingsAfter.notificationTime).toBe('08:15');
    expect(settingsAfter.defaultExpenseAccountId).toBe(acc.id);
    expect(settingsAfter.smsDetectionEnabled).toBe(true);
    expect(settingsAfter.smsAutoAddTransactionsEnabled).toBe(true);
    expect(settingsAfter.smsLastProcessingStatus).toBe('parsed');
    expect(await getOverallMonthlyBudget(db, '2026-10')).toBe(40_000); // local-only month kept
    expect(await getOverallMonthlyBudget(db, '2026-11')).toBe(75_000); // backup month merged
    expect(await getOverallMonthlyBudget(db, '2026-12')).toBe(80_000); // backup-only month added
  });

  it('27-28. preserves pending transactions and custom_sms_rules across restore', async () => {
    const acc = (await listAccounts(db))[0]!;
    const cat = (await listCategories(db, 'expense'))[0]!;
    const backup = parseAndValidateBackup(JSON.stringify(await createBackup(db)));

    await db.run(
      `INSERT INTO pending_transactions (
        id, fingerprint, reference_id, masked_account, suggested_type, amount_paise,
        local_date, merchant, payment_method, confidence, category_id, account_id,
        status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'expense', 4500, '2026-11-26', 'Cafe', 'upi', 90, ?, ?, 'pending', '2026-11-26', '2026-11-26')`,
      ['sms-p-1', 'fp-keep-1', 'ref1', 'XX1234', cat.id, acc.id],
    );
    const rule = await createCustomSmsRule(db, {
      name: 'Coffee Rule',
      keyword: 'STARBUCKS',
      matchType: 'contains',
      categoryId: cat.id,
      transactionType: 'expense',
      priority: 100,
    });

    await restoreBackup(db, backup);

    const pending = await listPendingSmsTransactions(db);
    expect(pending.some((p) => p.id === 'sms-p-1')).toBe(true);
    const rules = await listCustomSmsRules(db);
    expect(rules.some((r) => r.id === rule.id)).toBe(true);
  });

  it('29-31. broken FKs, mid-transaction SQLite failure, and Vault encryption failure roll back cleanly without mutating existing data', async () => {
    const acc = (await listAccounts(db))[0]!;
    const cat = (await listCategories(db, 'expense'))[0]!;
    const existingTx = await createTransaction(db, {
      type: 'expense',
      amountPaise: 1000,
      accountId: acc.id,
      categoryId: cat.id,
      localDate: '2026-11-01',
      note: 'Pre-existing Tx',
    });
    await ensureVaultKeyInitialized(db);
    const existingSecret = await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Pre-existing Vault', categoryId: null },
      { content: 'keep-me' },
    );
    const validBackup = clonePayload(await createBackup(db));
    validBackup.data.transactions.push({
      id: 'tx-new-before-fail',
      type: 'expense',
      amount_paise: 2222,
      category_id: cat.id,
      account_id: acc.id,
      counterparty_account_id: null,
      payment_method: 'cash',
      local_date: '2026-11-05',
      note: 'Must Rollback',
      merchant: null,
      loan_id: null,
      linked_transaction_id: null,
      sms_fingerprint: null,
      sms_reference_hash: null,
      source_fingerprint: null,
      reference_hmac: null,
      dedupe_key: null,
      created_at: '2026-11-05T00:00:00.000Z',
      updated_at: '2026-11-05T00:00:00.000Z',
    });

    // 29. Broken FK rejected before mutation
    const brokenFk = clonePayload(validBackup);
    brokenFk.data.transactions[0]!.account_id = 'missing-account-id';
    await expect(restoreBackup(db, brokenFk)).rejects.toThrow(/missing account/i);
    expect((await listTransactions(db)).map((t) => t.id)).toEqual([existingTx.id]);

    // 30. Mid-transaction SQLite failure rolls back both transactions and Vault
    await db.run(`
      CREATE TRIGGER fail_merge_vault_insert
      BEFORE INSERT ON vault_items
      BEGIN
        SELECT RAISE(ABORT, 'Mid-merge DB failure');
      END;
    `);
    const triggerBackup = clonePayload(validBackup);
    triggerBackup.data.vault_items_portable!.push({
      id: 'v-new-rollback',
      type: 'NOTE',
      title: 'Should Rollback',
      category_id: null,
      is_archived: 0,
      is_deleted: 0,
      deleted_at: null,
      created_at: '2026-11-05T00:00:00.000Z',
      updated_at: '2026-11-05T00:00:00.000Z',
      fields: { content: 'temp' },
    });
    await expect(restoreBackup(db, triggerBackup)).rejects.toThrow('Mid-merge DB failure');
    expect((await listTransactions(db)).map((t) => t.id)).toEqual([existingTx.id]);
    expect((await listVaultItems(db, {})).map((i) => i.id)).toEqual([existingSecret.id]);
    await db.run('DROP TRIGGER fail_merge_vault_insert');

    // 31. Vault encryption preparation failure mutates nothing in SQLite
    setVaultCipherDriver({
      ...softwareVaultDriver,
      encryptVaultField: async () => {
        throw new Error('Injected Vault encryption failure');
      },
    });
    await expect(restoreBackup(db, triggerBackup)).rejects.toThrow(
      'Vault restore aborted while encrypting imported fields',
    );
    expect((await listTransactions(db)).map((t) => t.id)).toEqual([existingTx.id]);
    expect((await listVaultItems(db, {})).map((i) => i.id)).toEqual([existingSecret.id]);
  });

  it('32. post-commit cleanup failure throws PostCommitCleanupError while preserving merged DB state', async () => {
    const acc = (await listAccounts(db))[0]!;
    const cat = (await listCategories(db, 'income'))[0]!;
    const localTx = await createTransaction(db, {
      type: 'income',
      amountPaise: 5000,
      accountId: acc.id,
      categoryId: cat.id,
      localDate: '2026-11-01',
      note: 'Local Merged Kept',
    });

    const backup = clonePayload(await createBackup(db));
    backup.data.transactions = [
      {
        id: 'tx-post-commit-merged',
        type: 'income',
        amount_paise: 7000,
        category_id: cat.id,
        account_id: acc.id,
        counterparty_account_id: null,
        payment_method: 'upi',
        local_date: '2026-11-02',
        note: 'Backup Merged Kept',
        merchant: null,
        loan_id: null,
        linked_transaction_id: null,
        sms_fingerprint: null,
        sms_reference_hash: null,
        source_fingerprint: null,
        reference_hmac: null,
        dedupe_key: null,
        created_at: '2026-11-02T00:00:00.000Z',
        updated_at: '2026-11-02T00:00:00.000Z',
      },
    ];

    jest
      .spyOn(notifyModule, 'notifyDataChanged')
      .mockRejectedValueOnce(new Error('Notify failed post-commit'));

    let caught: unknown = null;
    try {
      await restoreBackup(db, backup);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(PostCommitCleanupError);
    expect((caught as PostCommitCleanupError).committed).toBe(true);
    const notes = (await listTransactions(db)).map((t) => t.note).sort();
    expect(notes).toEqual(['Backup Merged Kept', 'Local Merged Kept']);
    void BACKUP_VERSION;
    void localTx;
  });

  it('invalidates investment pending-generation cache on successful restore and clearFinancialData, but not on failed restore', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);

    const today = '2026-11-27';
    markInvestmentPendingSynced(db, today);
    expect(isInvestmentPendingSyncNeeded(db, today)).toBe(false);

    // Failed restore (e.g., FK check failure inside transaction) rolls back and preserves cache state
    const badBackup = clonePayload(await createBackup(db));
    badBackup.data.transactions = [
      {
        id: 'tx-invalid-fk',
        type: 'expense',
        amount_paise: 1000,
        category_id: 'missing-category-id',
        account_id: 'missing-account-id',
        counterparty_account_id: null,
        payment_method: 'upi',
        local_date: '2026-11-01',
        note: 'Should Rollback',
        merchant: null,
        loan_id: null,
        linked_transaction_id: null,
        sms_fingerprint: null,
        sms_reference_hash: null,
        source_fingerprint: null,
        reference_hmac: null,
        dedupe_key: null,
        created_at: '2026-11-01T00:00:00.000Z',
        updated_at: '2026-11-01T00:00:00.000Z',
      },
    ];
    await expect(restoreBackup(db, badBackup)).rejects.toThrow();
    expect(isInvestmentPendingSyncNeeded(db, today)).toBe(false);
    expect(await listTransactions(db)).toHaveLength(0);

    // Successful restore invalidates the cache directly even without FinanceDataProvider
    const validBackup = clonePayload(await createBackup(db));
    await restoreBackup(db, validBackup);
    expect(isInvestmentPendingSyncNeeded(db, today)).toBe(true);

    // Successful clearFinancialData invalidates the cache directly even without FinanceDataProvider
    markInvestmentPendingSynced(db, today);
    expect(isInvestmentPendingSyncNeeded(db, today)).toBe(false);
    await clearFinancialData(db);
    expect(isInvestmentPendingSyncNeeded(db, today)).toBe(true);

    // clearFinancialData invalidates the cache immediately after DB commit even if clearDeferredSmsQueue fails
    markInvestmentPendingSynced(db, today);
    expect(isInvestmentPendingSyncNeeded(db, today)).toBe(false);
    const smsQueueSpy = jest
      .spyOn(databaseReadiness, 'clearDeferredSmsQueue')
      .mockRejectedValueOnce(new Error('SMS queue cleanup failed'));
    try {
      await expect(clearFinancialData(db)).rejects.toThrow('SMS queue cleanup failed');
      expect(isInvestmentPendingSyncNeeded(db, today)).toBe(true);
    } finally {
      smsQueueSpy.mockRestore();
    }
  });
});
