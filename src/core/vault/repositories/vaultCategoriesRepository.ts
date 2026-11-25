import type { DbClient } from '../../database/connection/adapter';
import { createId } from '../../../shared/utils/ids';
import { nowIso } from '../../../shared/utils/dates';
import type { VaultCategory, VaultCategoryRow } from '../types';
import { validateVaultCategoryName, VaultValidationError } from '../validation/vaultValidation';

export const UNCATEGORIZED_CATEGORY_NAME = 'Uncategorized';
export const UNCATEGORIZED_CATEGORY_ID = 'vault-cat-uncategorized';

export const INITIAL_VAULT_CATEGORIES = ['Personal', 'Work', 'Banking', 'Important'] as const;

export const DEFAULT_VAULT_CATEGORIES = [
  UNCATEGORIZED_CATEGORY_NAME,
  ...INITIAL_VAULT_CATEGORIES,
] as const;

function mapVaultCategoryRow(row: VaultCategoryRow): VaultCategory {
  return {
    id: row.id,
    name: row.name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function isDefaultVaultCategory(name?: string | null): boolean {
  if (!name) return false;
  return name.trim().toLowerCase() === UNCATEGORIZED_CATEGORY_NAME.toLowerCase();
}

export async function ensureDefaultVaultCategory(db: DbClient): Promise<VaultCategory> {
  const existing = await db.get<VaultCategoryRow>(
    'SELECT * FROM vault_categories WHERE LOWER(name) = ?',
    [UNCATEGORIZED_CATEGORY_NAME.toLowerCase()],
  );
  if (existing) {
    // Reassign any legacy orphaned/null category vault items to Uncategorized
    await db.run(
      'UPDATE vault_items SET category_id = ? WHERE category_id IS NULL OR category_id NOT IN (SELECT id FROM vault_categories)',
      [existing.id],
    );
    return mapVaultCategoryRow(existing);
  }

  const timestamp = nowIso();
  await db.run(
    'INSERT INTO vault_categories (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)',
    [UNCATEGORIZED_CATEGORY_ID, UNCATEGORIZED_CATEGORY_NAME, timestamp, timestamp],
  );

  await db.run(
    'UPDATE vault_items SET category_id = ? WHERE category_id IS NULL OR category_id NOT IN (SELECT id FROM vault_categories)',
    [UNCATEGORIZED_CATEGORY_ID],
  );

  return {
    id: UNCATEGORIZED_CATEGORY_ID,
    name: UNCATEGORIZED_CATEGORY_NAME,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

export async function insertVaultCategory(
  db: DbClient,
  name: string,
  id?: string,
): Promise<VaultCategory> {
  const validName = validateVaultCategoryName(name);

  // If user attempts to create Uncategorized, ensure default exists and return it
  if (isDefaultVaultCategory(validName)) {
    const defaultCat = await ensureDefaultVaultCategory(db);
    return defaultCat;
  }

  const existing = await db.get<VaultCategoryRow>(
    'SELECT * FROM vault_categories WHERE LOWER(name) = ?',
    [validName.toLowerCase()],
  );
  if (existing) {
    throw new VaultValidationError(`A category named "${validName}" already exists`);
  }

  const categoryId = id ?? createId();
  const timestamp = nowIso();

  await db.run(
    'INSERT INTO vault_categories (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)',
    [categoryId, validName, timestamp, timestamp],
  );

  return {
    id: categoryId,
    name: validName,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

export async function getVaultCategoryById(
  db: DbClient,
  id: string,
): Promise<VaultCategory | null> {
  const row = await db.get<VaultCategoryRow>('SELECT * FROM vault_categories WHERE id = ?', [id]);
  return row ? mapVaultCategoryRow(row) : null;
}

export async function listVaultCategories(db: DbClient): Promise<VaultCategory[]> {
  const rows = await db.all<VaultCategoryRow>('SELECT * FROM vault_categories ORDER BY name ASC');
  const mapped = rows.map(mapVaultCategoryRow);
  // Sort default Uncategorized category first, followed by alphabetical order
  return mapped.sort((a, b) => {
    if (isDefaultVaultCategory(a.name)) return -1;
    if (isDefaultVaultCategory(b.name)) return 1;
    return a.name.localeCompare(b.name);
  });
}

export async function updateVaultCategory(
  db: DbClient,
  id: string,
  name: string,
): Promise<VaultCategory> {
  const existing = await getVaultCategoryById(db, id);
  if (!existing) {
    throw new VaultValidationError(`Vault category "${id}" not found`);
  }
  if (isDefaultVaultCategory(existing.name)) {
    throw new VaultValidationError('The default Uncategorized category cannot be renamed');
  }

  const validName = validateVaultCategoryName(name);
  if (isDefaultVaultCategory(validName)) {
    throw new VaultValidationError('Cannot rename a category to the default "Uncategorized" name');
  }

  const duplicate = await db.get<VaultCategoryRow>(
    'SELECT * FROM vault_categories WHERE LOWER(name) = ? AND id != ?',
    [validName.toLowerCase(), id],
  );
  if (duplicate) {
    throw new VaultValidationError(`A category named "${validName}" already exists`);
  }

  const timestamp = nowIso();
  await db.run('UPDATE vault_categories SET name = ?, updated_at = ? WHERE id = ?', [
    validName,
    timestamp,
    id,
  ]);

  const updated = await getVaultCategoryById(db, id);
  if (!updated) {
    throw new Error(`Vault category "${id}" not found`);
  }
  return updated;
}

export async function seedVaultCategoriesIfEmpty(db: DbClient): Promise<VaultCategory[]> {
  await ensureDefaultVaultCategory(db);
  const existing = await listVaultCategories(db);

  // If only Uncategorized exists, seed initial custom categories
  if (existing.length <= 1) {
    for (const name of INITIAL_VAULT_CATEGORIES) {
      const alreadyHas = existing.some((c) => c.name.toLowerCase() === name.toLowerCase());
      if (!alreadyHas) {
        await insertVaultCategory(db, name);
      }
    }
  }
  return listVaultCategories(db);
}

export async function deleteVaultCategory(db: DbClient, id: string): Promise<void> {
  const existing = await getVaultCategoryById(db, id);
  if (!existing) {
    // Graceful no-op for nonexistent category ID
    return;
  }
  if (isDefaultVaultCategory(existing.name)) {
    throw new VaultValidationError('The default Uncategorized category cannot be deleted');
  }

  const defaultCategory = await ensureDefaultVaultCategory(db);
  if (existing.id === defaultCategory.id) {
    throw new VaultValidationError('The default Uncategorized category cannot be deleted');
  }

  const timestamp = nowIso();
  await db.withExclusiveTransaction(async (txDb) => {
    // Move all vault items belonging to the deleted category to Uncategorized
    await txDb.run('UPDATE vault_items SET category_id = ?, updated_at = ? WHERE category_id = ?', [
      defaultCategory.id,
      timestamp,
      id,
    ]);
    // Delete the custom category
    await txDb.run('DELETE FROM vault_categories WHERE id = ?', [id]);
  });
}
