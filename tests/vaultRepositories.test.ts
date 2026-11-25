import { describe, expect, it } from '@jest/globals';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import { migrate } from '../src/core/database/initialization/migrate';
import {
  deleteVaultCategory,
  getVaultCategoryById,
  insertVaultCategory,
  listVaultCategories,
  updateVaultCategory,
} from '../src/core/vault/repositories/vaultCategoriesRepository';
import {
  getVaultItemById,
  insertVaultItem,
  listVaultItems,
  setVaultItemArchived,
  setVaultItemDeleted,
  updateVaultItem,
} from '../src/core/vault/repositories/vaultItemsRepository';
import {
  deleteVaultItemData,
  getVaultItemData,
  listVaultItemDataForItem,
  upsertVaultItemData,
} from '../src/core/vault/repositories/vaultItemDataRepository';
import {
  deleteVaultSetting,
  getAllVaultSettings,
  getVaultSetting,
  setVaultSetting,
} from '../src/core/vault/repositories/vaultSettingsRepository';
import {
  deleteVaultItemCompletely,
  getVaultItemWithDecryptedFields,
  saveVaultItemWithFields,
} from '../src/core/vault/services/vaultService';
import { clearDecryptedVaultCache } from '../src/core/vault/services/vaultCacheService';
import { unlockVault, lockVault } from '../src/core/vault/services/vaultKeyService';
import { encryptVaultField } from '../src/core/vault/crypto/vaultCipher';
import {
  createAccount,
  createCategory,
  createTransaction,
  listAccounts,
} from '../src/core/database/repositories';

describe('Vault repositories & services isolation', () => {
  it('performs full CRUD operations on vault_categories', async () => {
    const db = await createSqlJsClient();
    await migrate(db);

    const created = await insertVaultCategory(db, 'Personal Finances');
    expect(created.id).toBeDefined();
    expect(created.name).toBe('Personal Finances');

    const retrieved = await getVaultCategoryById(db, created.id);
    expect(retrieved?.name).toBe('Personal Finances');

    const updated = await updateVaultCategory(db, created.id, 'Personal Credentials');
    expect(updated.name).toBe('Personal Credentials');

    const list = await listVaultCategories(db);
    expect(list).toHaveLength(1);
    expect(list[0]?.name).toBe('Personal Credentials');

    await deleteVaultCategory(db, created.id);
    expect(await getVaultCategoryById(db, created.id)).toBeNull();
  });

  it('performs CRUD, archiving and soft-deletion on vault_items', async () => {
    const db = await createSqlJsClient();
    await migrate(db);

    const category = await insertVaultCategory(db, 'Social');
    const item = await insertVaultItem(db, {
      type: 'PASSWORD',
      title: 'Twitter / X',
      categoryId: category.id,
    });

    expect(item.id).toBeDefined();
    expect(item.type).toBe('PASSWORD');
    expect(item.title).toBe('Twitter / X');
    expect(item.isArchived).toBe(false);
    expect(item.isDeleted).toBe(false);

    // Update
    const updated = await updateVaultItem(db, item.id, { title: 'X (formerly Twitter)' });
    expect(updated.title).toBe('X (formerly Twitter)');

    // Archive
    await setVaultItemArchived(db, item.id, true);
    const archivedItem = await getVaultItemById(db, item.id);
    expect(archivedItem?.isArchived).toBe(true);

    // By default listVaultItems excludes archived
    expect(await listVaultItems(db)).toHaveLength(0);
    // With includeArchived = true
    expect(await listVaultItems(db, { includeArchived: true })).toHaveLength(1);

    // Soft delete
    await setVaultItemDeleted(db, item.id, true);
    const deletedItem = await getVaultItemById(db, item.id);
    expect(deletedItem?.isDeleted).toBe(true);
    expect(deletedItem?.deletedAt).toBeDefined();

    expect(await listVaultItems(db, { includeArchived: true, includeDeleted: false })).toHaveLength(
      0,
    );
  });

  it('upserts and manages encrypted field data in vault_item_data', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await unlockVault(db);

    const item = await insertVaultItem(db, {
      type: 'NOTE',
      title: 'Secret Recovery Phrase',
    });

    const encrypted = await encryptVaultField(item.id, 'content', 'word1 word2 word3 word4');
    const savedData = await upsertVaultItemData(db, {
      itemId: item.id,
      fieldKey: 'content',
      encrypted,
    });

    expect(savedData.fieldKey).toBe('content');
    expect(savedData.ciphertext).toBe(encrypted.ciphertext);

    const fetched = await getVaultItemData(db, item.id, 'content');
    expect(fetched?.ciphertext).toBe(encrypted.ciphertext);

    const allData = await listVaultItemDataForItem(db, item.id);
    expect(allData).toHaveLength(1);

    await deleteVaultItemData(db, item.id, 'content');
    expect(await getVaultItemData(db, item.id, 'content')).toBeNull();
  });

  it('saves and reads Vault items with automatic field encryption via VaultService', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await unlockVault(db);

    const item = await saveVaultItemWithFields(
      db,
      {
        type: 'PASSWORD',
        title: 'Work Email',
      },
      {
        username: 'employee@company.com',
        password: 'UltraSecurePassword99$',
      },
    );

    expect(item.id).toBeDefined();

    // Sensitive field values must never be stored as plaintext in SQLite
    const rawRows = await db.all<{ field_key: string; ciphertext: string }>(
      'SELECT field_key, ciphertext FROM vault_item_data WHERE item_id = ?',
      [item.id],
    );
    expect(rawRows).toHaveLength(2);
    for (const row of rawRows) {
      expect(row.ciphertext).not.toContain('employee@company.com');
      expect(row.ciphertext).not.toContain('UltraSecurePassword99$');
    }

    // Decrypted retrieval through VaultService
    const result = await getVaultItemWithDecryptedFields(db, item.id);
    expect(result).not.toBeNull();
    expect(result?.fields.username).toBe('employee@company.com');
    expect(result?.fields.password).toBe('UltraSecurePassword99$');

    // Complete deletion deletes item and all encrypted fields
    await deleteVaultItemCompletely(db, item.id);
    expect(await getVaultItemById(db, item.id)).toBeNull();
    expect(await listVaultItemDataForItem(db, item.id)).toHaveLength(0);
  });

  it('manages vault_settings isolated from finance settings', async () => {
    const db = await createSqlJsClient();
    await migrate(db);

    await setVaultSetting(db, 'biometric_timeout_seconds', '60');
    await setVaultSetting(db, 'clipboard_clear_seconds', '30');

    expect(await getVaultSetting(db, 'biometric_timeout_seconds')).toBe('60');
    expect(await getVaultSetting(db, 'clipboard_clear_seconds')).toBe('30');

    const all = await getAllVaultSettings(db);
    expect(all).toEqual({
      biometric_timeout_seconds: '60',
      clipboard_clear_seconds: '30',
    });

    await deleteVaultSetting(db, 'clipboard_clear_seconds');
    expect(await getVaultSetting(db, 'clipboard_clear_seconds')).toBeNull();
  });

  it('guarantees complete isolation between Finance repositories and Vault repositories', async () => {
    const db = await createSqlJsClient();
    await migrate(db);
    await unlockVault(db);

    // Create finance entities
    const account = await createAccount(db, {
      name: 'Salary Account',
      type: 'bank',
      openingBalancePaise: 10000000,
    });

    const category = await createCategory(db, {
      name: 'Salary',
      kind: 'income',
      icon: 'salary',
      color: '#4caf50',
    });

    await createTransaction(db, {
      type: 'income',
      amountPaise: 5000000,
      categoryId: category.id,
      accountId: account.id,
      paymentMethod: 'bank_transfer',
      localDate: '2026-01-01',
      merchant: 'Employer Inc',
    });

    // Create Vault entities
    const vaultItem = await saveVaultItemWithFields(
      db,
      {
        type: 'NOTE',
        title: 'Private Tax Records',
      },
      {
        body: 'Tax declaration confirmation number XYZ-98765',
      },
    );
    expect(vaultItem.id).toBeDefined();

    // Verify finance data cannot see or alter Vault data
    const accounts = await listAccounts(db);
    expect(accounts.map((a) => a.id)).toContain(account.id);

    // Verify finance tables contain zero vault references
    const transRows = await db.all<{ note: string | null }>('SELECT note FROM transactions');
    expect(transRows.every((r) => r.note !== 'Tax declaration confirmation number XYZ-98765')).toBe(
      true,
    );

    // Verify Vault tables contain zero financial transaction records
    const vaultRows = await db.all<{ title: string }>('SELECT title FROM vault_items');
    expect(vaultRows.map((v) => v.title)).toEqual(['Private Tax Records']);

    // Locking vault does not affect finance queries
    await lockVault();
    clearDecryptedVaultCache();

    const accountsAfterVaultLock = await listAccounts(db);
    expect(accountsAfterVaultLock).toHaveLength(1);
    expect(accountsAfterVaultLock[0]?.name).toBe('Salary Account');
  });
});
