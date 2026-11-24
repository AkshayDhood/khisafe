import type { DbClient } from '../../database/connection/adapter';
import { createId } from '../../../shared/utils/ids';
import { nowIso } from '../../../shared/utils/dates';
import type { VaultCategory, VaultCategoryRow } from '../types';
import { validateVaultCategoryName } from '../validation/vaultValidation';

function mapVaultCategoryRow(row: VaultCategoryRow): VaultCategory {
  return {
    id: row.id,
    name: row.name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function insertVaultCategory(
  db: DbClient,
  name: string,
  id?: string,
): Promise<VaultCategory> {
  const validName = validateVaultCategoryName(name);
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
  return rows.map(mapVaultCategoryRow);
}

export async function updateVaultCategory(
  db: DbClient,
  id: string,
  name: string,
): Promise<VaultCategory> {
  const validName = validateVaultCategoryName(name);
  const timestamp = nowIso();

  await db.run('UPDATE vault_categories SET name = ?, updated_at = ? WHERE id = ?', [
    validName,
    timestamp,
    id,
  ]);

  const existing = await getVaultCategoryById(db, id);
  if (!existing) {
    throw new Error(`Vault category "${id}" not found`);
  }
  return existing;
}

export async function deleteVaultCategory(db: DbClient, id: string): Promise<void> {
  await db.run('DELETE FROM vault_categories WHERE id = ?', [id]);
}
