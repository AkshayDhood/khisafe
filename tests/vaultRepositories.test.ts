import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { Platform } from 'react-native';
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
  getEncryptedVaultPassword,
  getVaultItemWithFields,
  saveVaultItemWithFields,
} from '../src/core/vault/services/vaultService';
import {
  decryptPassword,
  isEncryptedPasswordEnvelope,
} from '../src/core/vault/services/passwordCipher';
import {
  createAccount,
  createCategory,
  createTransaction,
  listAccounts,
} from '../src/core/database/repositories';

describe('Vault repositories & services (password-only encryption)', () => {
  const originalOs = Platform.OS;

  beforeAll(() => {
    Platform.OS = 'android';
  });

  afterAll(() => {
    Platform.OS = originalOs;
  });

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

    const updated = await updateVaultItem(db, item.id, { title: 'X (formerly Twitter)' });
    expect(updated.title).toBe('X (formerly Twitter)');

    await setVaultItemArchived(db, item.id, true);
    expect((await getVaultItemById(db, item.id))?.isArchived).toBe(true);
    expect(await listVaultItems(db)).toHaveLength(0);
    expect(await listVaultItems(db, { includeArchived: true })).toHaveLength(1);

    await setVaultItemDeleted(db, item.id, true);
    const deletedItem = await getVaultItemById(db, item.id);
    expect(deletedItem?.isDeleted).toBe(true);
    expect(deletedItem?.deletedAt).toBeDefined();
    expect(await listVaultItems(db, { includeArchived: true, includeDeleted: false })).toHaveLength(
      0,
    );
  });

  it('upserts and manages field values in vault_item_data', async () => {
    const db = await createSqlJsClient();
    await migrate(db);

    const item = await insertVaultItem(db, {
      type: 'NOTE',
      title: 'Personal Note',
    });

    const savedData = await upsertVaultItemData(db, {
      itemId: item.id,
      fieldKey: 'content',
      value: 'hello world',
    });

    expect(savedData.fieldKey).toBe('content');
    expect(savedData.value).toBe('hello world');

    const fetched = await getVaultItemData(db, item.id, 'content');
    expect(fetched?.value).toBe('hello world');

    expect(await listVaultItemDataForItem(db, item.id)).toHaveLength(1);

    await deleteVaultItemData(db, item.id, 'content');
    expect(await getVaultItemData(db, item.id, 'content')).toBeNull();
  });

  it('encrypts only PASSWORD/password and keeps other fields as ordinary values', async () => {
    const db = await createSqlJsClient();
    await migrate(db);

    const item = await saveVaultItemWithFields(
      db,
      { type: 'PASSWORD', title: 'Work Email' },
      { username: 'employee@company.com', password: 'UltraSecurePassword99$' },
    );

    const rawRows = await db.all<{ field_key: string; value: string }>(
      'SELECT field_key, value FROM vault_item_data WHERE item_id = ?',
      [item.id],
    );
    const byKey = new Map(rawRows.map((r) => [r.field_key, r.value]));
    expect(byKey.get('username')).toBe('employee@company.com');
    expect(isEncryptedPasswordEnvelope(byKey.get('password')!)).toBe(true);
    expect(byKey.get('password')).not.toContain('UltraSecurePassword99$');

    // General read omits password completely
    const result = await getVaultItemWithFields(db, item.id);
    expect(result?.fields.username).toBe('employee@company.com');
    expect(result?.fields.password).toBeUndefined();

    // Explicit encrypted fetch + decrypt
    const encrypted = await getEncryptedVaultPassword(db, item.id);
    expect(await decryptPassword(encrypted!)).toBe('UltraSecurePassword99$');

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

    expect(await getAllVaultSettings(db)).toEqual({
      biometric_timeout_seconds: '60',
      clipboard_clear_seconds: '30',
    });

    await deleteVaultSetting(db, 'clipboard_clear_seconds');
    expect(await getVaultSetting(db, 'clipboard_clear_seconds')).toBeNull();
  });

  it('keeps Finance repositories and Vault repositories isolated', async () => {
    const db = await createSqlJsClient();
    await migrate(db);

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

    await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Private Tax Records' },
      { body: 'Tax declaration confirmation number XYZ-98765' },
    );

    expect((await listAccounts(db)).map((a) => a.id)).toContain(account.id);
    const transRows = await db.all<{ note: string | null }>('SELECT note FROM transactions');
    expect(transRows.every((r) => r.note !== 'Tax declaration confirmation number XYZ-98765')).toBe(
      true,
    );
    const vaultRows = await db.all<{ title: string }>('SELECT title FROM vault_items');
    expect(vaultRows.map((v) => v.title)).toEqual(['Private Tax Records']);
  });
});
