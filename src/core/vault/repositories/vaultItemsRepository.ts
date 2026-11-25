import type { DbClient, SqlValue } from '../../database/connection/adapter';
import { createId } from '../../../shared/utils/ids';
import { nowIso } from '../../../shared/utils/dates';
import type { VaultItem, VaultItemInput, VaultItemRow, VaultItemType } from '../types';
import { validateVaultItemInput } from '../validation/vaultValidation';
import { ensureDefaultVaultCategory } from './vaultCategoriesRepository';

function mapVaultItemRow(row: VaultItemRow): VaultItem {
  return {
    id: row.id,
    type: row.type as VaultItemType,
    title: row.title,
    categoryId: row.category_id,
    isArchived: Boolean(row.is_archived),
    isDeleted: Boolean(row.is_deleted),
    deletedAt: row.deleted_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function insertVaultItem(db: DbClient, input: VaultItemInput): Promise<VaultItem> {
  validateVaultItemInput(input);
  const id = input.id ?? createId();
  const timestamp = nowIso();
  const isArchived = input.isArchived ? 1 : 0;
  const isDeleted = input.isDeleted ? 1 : 0;
  const deletedAt = input.deletedAt ?? (isDeleted ? timestamp : null);

  let categoryId = input.categoryId ?? null;
  if (!categoryId) {
    const defaultCat = await ensureDefaultVaultCategory(db);
    categoryId = defaultCat.id;
  }

  await db.run(
    `
    INSERT INTO vault_items (
      id, type, title, category_id, is_archived, is_deleted, deleted_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `,
    [
      id,
      input.type,
      input.title.trim(),
      categoryId,
      isArchived,
      isDeleted,
      deletedAt,
      timestamp,
      timestamp,
    ],
  );

  return {
    id,
    type: input.type,
    title: input.title.trim(),
    categoryId,
    isArchived: Boolean(isArchived),
    isDeleted: Boolean(isDeleted),
    deletedAt,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

export async function getVaultItemById(db: DbClient, id: string): Promise<VaultItem | null> {
  const row = await db.get<VaultItemRow>('SELECT * FROM vault_items WHERE id = ?', [id]);
  return row ? mapVaultItemRow(row) : null;
}

export async function listVaultItems(
  db: DbClient,
  filter?: {
    type?: VaultItemType;
    categoryId?: string | null;
    includeArchived?: boolean;
    includeDeleted?: boolean;
  },
): Promise<VaultItem[]> {
  const conditions: string[] = [];
  const params: SqlValue[] = [];

  if (filter?.type) {
    conditions.push('type = ?');
    params.push(filter.type);
  }

  if (filter?.categoryId !== undefined) {
    if (filter.categoryId === null) {
      conditions.push('category_id IS NULL');
    } else {
      conditions.push('category_id = ?');
      params.push(filter.categoryId);
    }
  }

  if (!filter?.includeArchived) {
    conditions.push('is_archived = 0');
  }

  if (!filter?.includeDeleted) {
    conditions.push('is_deleted = 0');
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = await db.all<VaultItemRow>(
    `SELECT * FROM vault_items ${whereClause} ORDER BY updated_at DESC`,
    params,
  );

  return rows.map(mapVaultItemRow);
}

export async function updateVaultItem(
  db: DbClient,
  id: string,
  updates: Partial<VaultItemInput>,
): Promise<VaultItem> {
  const existing = await getVaultItemById(db, id);
  if (!existing) {
    throw new Error(`Vault item "${id}" not found`);
  }

  const updatedType = updates.type ?? existing.type;
  const updatedTitle = (updates.title ?? existing.title).trim();
  let updatedCategoryId =
    updates.categoryId !== undefined ? updates.categoryId : existing.categoryId;
  if (!updatedCategoryId) {
    const defaultCat = await ensureDefaultVaultCategory(db);
    updatedCategoryId = defaultCat.id;
  }
  const isArchived =
    updates.isArchived !== undefined ? (updates.isArchived ? 1 : 0) : existing.isArchived ? 1 : 0;
  const isDeleted =
    updates.isDeleted !== undefined ? (updates.isDeleted ? 1 : 0) : existing.isDeleted ? 1 : 0;
  const timestamp = nowIso();
  const deletedAt = isDeleted ? (updates.deletedAt ?? existing.deletedAt ?? timestamp) : null;

  validateVaultItemInput({ type: updatedType, title: updatedTitle });

  await db.run(
    `
    UPDATE vault_items SET
      type = ?,
      title = ?,
      category_id = ?,
      is_archived = ?,
      is_deleted = ?,
      deleted_at = ?,
      updated_at = ?
    WHERE id = ?
  `,
    [updatedType, updatedTitle, updatedCategoryId, isArchived, isDeleted, deletedAt, timestamp, id],
  );

  return {
    id,
    type: updatedType,
    title: updatedTitle,
    categoryId: updatedCategoryId,
    isArchived: Boolean(isArchived),
    isDeleted: Boolean(isDeleted),
    deletedAt,
    createdAt: existing.createdAt,
    updatedAt: timestamp,
  };
}

export async function setVaultItemArchived(
  db: DbClient,
  id: string,
  isArchived: boolean,
): Promise<void> {
  await db.run('UPDATE vault_items SET is_archived = ?, updated_at = ? WHERE id = ?', [
    isArchived ? 1 : 0,
    nowIso(),
    id,
  ]);
}

export async function setVaultItemDeleted(
  db: DbClient,
  id: string,
  isDeleted: boolean,
): Promise<void> {
  const timestamp = nowIso();
  await db.run(
    'UPDATE vault_items SET is_deleted = ?, deleted_at = ?, updated_at = ? WHERE id = ?',
    [isDeleted ? 1 : 0, isDeleted ? timestamp : null, timestamp, id],
  );
}

export async function hardDeleteVaultItem(db: DbClient, id: string): Promise<void> {
  await db.run('DELETE FROM vault_items WHERE id = ?', [id]);
}
