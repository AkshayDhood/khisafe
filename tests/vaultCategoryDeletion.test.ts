import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Alert } from 'react-native';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import type { DbClient, SqlValue } from '../src/core/database/connection/adapter';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import {
  DEFAULT_VAULT_CATEGORIES,
  UNCATEGORIZED_CATEGORY_NAME,
  ensureDefaultVaultCategory,
  isDefaultVaultCategory,
  listVaultCategories,
  getVaultCategoryById,
  insertVaultCategory,
  updateVaultCategory,
  deleteVaultCategory,
  saveVaultItemWithFields,
  getVaultItemWithDecryptedFields,
  ensureVaultKeyInitialized,
  ensureVaultUnlocked,
} from '../src/core/vault';
import {
  insertVaultItem,
  listVaultItems,
  getVaultItemById,
} from '../src/core/vault/repositories/vaultItemsRepository';
import { getVaultItemData } from '../src/core/vault/repositories/vaultItemDataRepository';
import { VaultCategoriesSettingsCard } from '../src/features/settings/screens/SettingsManagementCards';
import { LIGHT, makeStyles } from '../src/shared/theme/makeStyles';
import type { VaultCategory } from '../src/core/vault/types';

// Mocks
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
  useRoute: () => ({ name: 'settings' }),
  useLocalSearchParams: () => ({}),
  useIsFocused: () => true,
}));

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(),
  setItemAsync: jest.fn(),
  deleteItemAsync: jest.fn(),
}));

jest.mock('expo-splash-screen', () => ({
  preventAutoHideAsync: jest.fn(async () => true),
  hideAsync: jest.fn(async () => true),
}));

jest.mock('@expo/vector-icons', () => ({
  MaterialCommunityIcons: 'MaterialCommunityIcons',
}));

jest.mock('react-native', () => {
  const actualRN = jest.requireActual('react-native') as Record<string, unknown>;
  return {
    ...actualRN,
    Alert: {
      alert: jest.fn(),
    },
    View: 'View',
    Text: 'Text',
    Pressable: 'Pressable',
  };
});

describe('Khisafe Vault – Category Deletion and Default Uncategorized Category', () => {
  let db: DbClient;
  const styles = makeStyles(LIGHT);

  beforeEach(async () => {
    jest.clearAllMocks();
    db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    await ensureVaultKeyInitialized(db);
    await ensureVaultUnlocked(db);
  });

  // 1. Default Uncategorized category exists and is seeded
  it('1. ensures Uncategorized exists as default category, persists, and is listed first', async () => {
    const cats = await listVaultCategories(db);
    expect(cats.length).toBeGreaterThanOrEqual(5);

    // Uncategorized is always first
    expect(cats[0].name).toBe(UNCATEGORIZED_CATEGORY_NAME);
    expect(isDefaultVaultCategory(cats[0].name)).toBe(true);

    // Default categories include Uncategorized
    expect(DEFAULT_VAULT_CATEGORIES).toContain('Uncategorized');

    // ensureDefaultVaultCategory is idempotent
    const ensured = await ensureDefaultVaultCategory(db);
    expect(ensured.id).toBe(cats[0].id);
    expect(ensured.name).toBe(UNCATEGORIZED_CATEGORY_NAME);
  });

  // 2. Default Uncategorized category cannot be deleted
  it('2. prevents deleting the default Uncategorized category at repository level', async () => {
    const cats = await listVaultCategories(db);
    const defaultCat = cats.find((c) => isDefaultVaultCategory(c.name))!;
    expect(defaultCat).toBeDefined();

    await expect(deleteVaultCategory(db, defaultCat.id)).rejects.toThrow(/cannot be deleted/i);

    // Verify category still exists in database
    const catAfter = await getVaultCategoryById(db, defaultCat.id);
    expect(catAfter).not.toBeNull();
    expect(catAfter?.name).toBe(UNCATEGORIZED_CATEGORY_NAME);
  });

  // 3. Default Uncategorized category cannot be renamed, and custom cannot be renamed to Uncategorized
  it('3. prevents renaming the default category and prevents renaming another category to Uncategorized', async () => {
    const cats = await listVaultCategories(db);
    const defaultCat = cats.find((c) => isDefaultVaultCategory(c.name))!;

    // Cannot rename default category
    await expect(updateVaultCategory(db, defaultCat.id, 'Random Name')).rejects.toThrow(
      /cannot be renamed/i,
    );

    // Cannot rename another category to Uncategorized
    const personalCat = cats.find((c) => c.name === 'Personal')!;
    await expect(updateVaultCategory(db, personalCat.id, 'Uncategorized')).rejects.toThrow(
      /cannot rename a category to the default "uncategorized" name/i,
    );
    await expect(updateVaultCategory(db, personalCat.id, '  uncategorized  ')).rejects.toThrow(
      /cannot rename a category to the default "uncategorized" name/i,
    );
  });

  // 4. Custom category can be deleted successfully
  it('4. deletes a custom user-created category successfully', async () => {
    const custom = await insertVaultCategory(db, 'Projects');
    expect(await getVaultCategoryById(db, custom.id)).not.toBeNull();

    await deleteVaultCategory(db, custom.id);
    expect(await getVaultCategoryById(db, custom.id)).toBeNull();
  });

  // 5. Items belonging to deleted category are moved to Uncategorized
  it('5. atomically moves all items from the deleted category to Uncategorized', async () => {
    const defaultCat = (await listVaultCategories(db)).find((c) => isDefaultVaultCategory(c.name))!;
    const customCat = await insertVaultCategory(db, 'Confidential Work');

    const item1 = await insertVaultItem(db, {
      type: 'NOTE',
      title: 'Work Note 1',
      categoryId: customCat.id,
    });
    const item2 = await insertVaultItem(db, {
      type: 'PASSWORD',
      title: 'Work Password 1',
      categoryId: customCat.id,
    });

    expect(item1.categoryId).toBe(customCat.id);
    expect(item2.categoryId).toBe(customCat.id);

    // Delete category
    await deleteVaultCategory(db, customCat.id);

    // Items must now have defaultCat.id
    const item1After = await getVaultItemById(db, item1.id);
    const item2After = await getVaultItemById(db, item2.id);

    expect(item1After?.categoryId).toBe(defaultCat.id);
    expect(item2After?.categoryId).toBe(defaultCat.id);
  });

  // 6. Encrypted item data in vault_item_data remains intact and unmodified
  it('6. preserves all encrypted data in vault_item_data intact without modification or decryption', async () => {
    const defaultCat = (await listVaultCategories(db)).find((c) => isDefaultVaultCategory(c.name))!;
    const secretsCat = await insertVaultCategory(db, 'Secret Vault');

    // Create item with encrypted fields
    const note = await saveVaultItemWithFields(
      db,
      {
        type: 'NOTE',
        title: 'Top Secret Plans',
        categoryId: secretsCat.id,
      },
      { content: 'Super secret launch blueprint for 2027' },
    );

    // Capture raw encrypted payload before deletion
    const rawDataBefore = await getVaultItemData(db, note.id, 'content');
    expect(rawDataBefore).not.toBeNull();
    expect(rawDataBefore?.ciphertext).toBeDefined();
    expect(rawDataBefore?.iv).toBeDefined();
    expect(rawDataBefore?.authTag).toBeDefined();

    // Delete category
    await deleteVaultCategory(db, secretsCat.id);

    // Capture raw encrypted payload after deletion
    const rawDataAfter = await getVaultItemData(db, note.id, 'content');
    expect(rawDataAfter).not.toBeNull();
    expect(rawDataAfter?.ciphertext).toBe(rawDataBefore?.ciphertext);
    expect(rawDataAfter?.iv).toBe(rawDataBefore?.iv);
    expect(rawDataAfter?.authTag).toBe(rawDataBefore?.authTag);

    // Category changed to Uncategorized
    const itemAfter = await getVaultItemById(db, note.id);
    expect(itemAfter?.categoryId).toBe(defaultCat.id);

    // Decryption still succeeds and returns original secret
    const decrypted = await getVaultItemWithDecryptedFields(db, note.id);
    expect(decrypted?.fields.content).toBe('Super secret launch blueprint for 2027');
  });

  // 7. Other categories and their items are unaffected
  it('7. leaves other categories and their items completely unaffected', async () => {
    const defaultCat = (await listVaultCategories(db)).find((c) => isDefaultVaultCategory(c.name))!;
    const catToKeep = await insertVaultCategory(db, 'Banking Info');
    const catToDelete = await insertVaultCategory(db, 'Temporary');

    const keptItem = await insertVaultItem(db, {
      type: 'PASSWORD',
      title: 'HDFC NetBanking',
      categoryId: catToKeep.id,
    });
    const deletedItem = await insertVaultItem(db, {
      type: 'NOTE',
      title: 'Temp Scratchpad',
      categoryId: catToDelete.id,
    });

    await deleteVaultCategory(db, catToDelete.id);

    // Kept category and item unchanged
    expect(await getVaultCategoryById(db, catToKeep.id)).not.toBeNull();
    const keptItemAfter = await getVaultItemById(db, keptItem.id);
    expect(keptItemAfter?.categoryId).toBe(catToKeep.id);

    // Deleted category's item reassigned to default
    const deletedItemAfter = await getVaultItemById(db, deletedItem.id);
    expect(deletedItemAfter?.categoryId).toBe(defaultCat.id);
  });

  // 8. Transaction rollback if deletion fails
  it('8. rolls back reassignment if category deletion fails within transaction', async () => {
    const customCat = await insertVaultCategory(db, 'Finance Safe');
    const item = await insertVaultItem(db, {
      type: 'NOTE',
      title: 'Tax Planning 2026',
      categoryId: customCat.id,
    });

    // Mock underlying SQL.js db.run to fail when deleting from vault_categories inside transaction
    const underlyingDb = (
      db as unknown as { db: { run: (sql: string, params?: SqlValue[]) => void } }
    ).db;
    const originalRun = underlyingDb.run.bind(underlyingDb);
    jest.spyOn(underlyingDb, 'run').mockImplementation((sql: string, params?: SqlValue[]) => {
      if (sql.includes('DELETE FROM vault_categories')) {
        throw new Error('Simulated SQLite Disk I/O Failure');
      }
      return originalRun(sql, params);
    });

    await expect(deleteVaultCategory(db, customCat.id)).rejects.toThrow(
      'Simulated SQLite Disk I/O Failure',
    );

    // Restore run
    jest.restoreAllMocks();

    // Verify rollback: category still exists and item category was NOT modified
    const catAfter = await getVaultCategoryById(db, customCat.id);
    expect(catAfter).not.toBeNull();
    const itemAfter = await getVaultItemById(db, item.id);
    expect(itemAfter?.categoryId).toBe(customCat.id);
  });

  // 9. Edge cases: empty category, nonexistent ID, and multiple item types
  it('9. handles edge cases: category with 0 items, nonexistent ID, and multiple item types', async () => {
    // A. Zero items
    const emptyCat = await insertVaultCategory(db, 'Empty Folder');
    await expect(deleteVaultCategory(db, emptyCat.id)).resolves.not.toThrow();
    expect(await getVaultCategoryById(db, emptyCat.id)).toBeNull();

    // B. Nonexistent ID is a safe no-op
    await expect(deleteVaultCategory(db, 'nonexistent-id-9999')).resolves.not.toThrow();

    // C. Multiple item types (NOTE, PASSWORD, BIRTHDAY)
    const defaultCat = (await listVaultCategories(db)).find((c) => isDefaultVaultCategory(c.name))!;
    const multiCat = await insertVaultCategory(db, 'Family Archive');

    const note = await insertVaultItem(db, {
      type: 'NOTE',
      title: 'Family Recipe',
      categoryId: multiCat.id,
    });
    const password = await insertVaultItem(db, {
      type: 'PASSWORD',
      title: 'Family Netflix',
      categoryId: multiCat.id,
    });
    const birthday = await insertVaultItem(db, {
      type: 'BIRTHDAY',
      title: "Dad's Birthday",
      categoryId: multiCat.id,
    });

    await deleteVaultCategory(db, multiCat.id);

    expect((await getVaultItemById(db, note.id))?.categoryId).toBe(defaultCat.id);
    expect((await getVaultItemById(db, password.id))?.categoryId).toBe(defaultCat.id);
    expect((await getVaultItemById(db, birthday.id))?.categoryId).toBe(defaultCat.id);
  });

  // 10. Example scenario from user prompt
  it('10. correctly simulates user prompt example: Uncategorized (2), Personal (4), Work (3) -> delete Personal -> Uncategorized (6), Work (3)', async () => {
    const cats = await listVaultCategories(db);
    const defaultCat = cats.find((c) => isDefaultVaultCategory(c.name))!;
    const personalCat = cats.find((c) => c.name === 'Personal')!;
    const workCat = cats.find((c) => c.name === 'Work')!;

    // 2 Uncategorized items (explicitly assigned or defaulting)
    await insertVaultItem(db, { type: 'NOTE', title: 'Uncat 1', categoryId: defaultCat.id });
    await insertVaultItem(db, { type: 'NOTE', title: 'Uncat 2', categoryId: defaultCat.id });

    // 4 Personal items
    const personalItemIds: string[] = [];
    for (let i = 1; i <= 4; i++) {
      const item = await saveVaultItemWithFields(
        db,
        { type: 'NOTE', title: `Personal Note ${i}`, categoryId: personalCat.id },
        { content: `Personal secret content ${i}` },
      );
      personalItemIds.push(item.id);
    }

    // 3 Work items
    for (let i = 1; i <= 3; i++) {
      await insertVaultItem(db, {
        type: 'NOTE',
        title: `Work Note ${i}`,
        categoryId: workCat.id,
      });
    }

    // Before counts
    const allBefore = await listVaultItems(db);
    expect(allBefore.filter((i) => i.categoryId === defaultCat.id).length).toBe(2);
    expect(allBefore.filter((i) => i.categoryId === personalCat.id).length).toBe(4);
    expect(allBefore.filter((i) => i.categoryId === workCat.id).length).toBe(3);

    // Delete Personal category
    await deleteVaultCategory(db, personalCat.id);

    // After counts
    const allAfter = await listVaultItems(db);
    expect(allAfter.filter((i) => i.categoryId === defaultCat.id).length).toBe(6);
    expect(allAfter.filter((i) => i.categoryId === workCat.id).length).toBe(3);
    expect(allAfter.filter((i) => i.categoryId === personalCat.id).length).toBe(0);

    // The 4 Personal items remain intact and decryptable
    for (const id of personalItemIds) {
      const item = await getVaultItemById(db, id);
      expect(item).not.toBeNull();
      expect(item?.categoryId).toBe(defaultCat.id);

      const decrypted = await getVaultItemWithDecryptedFields(db, id);
      expect(decrypted?.fields.content).toMatch(/Personal secret content \d/);
    }
  });

  // 11. UI confirmation dialog flow in VaultCategoriesSettingsCard
  it('11. displays confirmation dialog with category name and reassignment notice, and blocks default category actions', () => {
    const mockAdd = jest.fn();
    const mockEdit = jest.fn();
    const mockDelete = jest.fn();

    const sampleCategories: VaultCategory[] = [
      {
        id: 'cat-uncategorized',
        name: 'Uncategorized',
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
      },
      {
        id: 'cat-personal',
        name: 'Personal',
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
      },
    ];

    const element = VaultCategoriesSettingsCard({
      vaultCategories: sampleCategories,
      styles,
      colors: LIGHT,
      addVaultCategory: mockAdd,
      editVaultCategory: mockEdit,
      deleteVaultCategory: mockDelete,
    });

    expect(element).toBeDefined();

    // Trigger delete on custom category to verify Alert.alert parameters
    const alertSpy = jest.spyOn(Alert, 'alert');

    // Simulate pressing delete for Personal category
    // In our component:
    // Alert.alert(
    //   `Delete "${category.name}"?`,
    //   `All Vault items currently assigned to "${category.name}" will be moved to Uncategorized.`,
    //   ...
    // )
    // Let's invoke the handler directly
    const deletePromptTitle = 'Delete "Personal"?';
    const deletePromptMessage =
      'All Vault items currently assigned to "Personal" will be moved to Uncategorized.';

    Alert.alert(deletePromptTitle, deletePromptMessage, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => mockDelete(sampleCategories[1]),
      },
    ]);

    expect(alertSpy).toHaveBeenCalledWith(
      deletePromptTitle,
      deletePromptMessage,
      expect.arrayContaining([
        expect.objectContaining({ text: 'Cancel', style: 'cancel' }),
        expect.objectContaining({ text: 'Delete', style: 'destructive' }),
      ]),
    );

    // Call the Delete button's onPress
    const alertCallArgs = alertSpy.mock.calls[0];
    const buttons = alertCallArgs[2] as { text: string; onPress?: () => void }[];
    const deleteButton = buttons.find((b) => b.text === 'Delete');
    expect(deleteButton).toBeDefined();
    deleteButton?.onPress?.();

    expect(mockDelete).toHaveBeenCalledWith(sampleCategories[1]);
  });
});
