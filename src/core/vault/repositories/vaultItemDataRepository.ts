import type { DbClient } from '../../database/connection/adapter';
import { createId } from '../../../shared/utils/ids';
import { nowIso } from '../../../shared/utils/dates';
import type { VaultItemData, VaultItemDataRow } from '../types';
import { validateVaultFieldKey } from '../validation/vaultValidation';

function mapVaultItemDataRow(row: VaultItemDataRow): VaultItemData {
  return {
    id: row.id,
    itemId: row.item_id,
    fieldKey: row.field_key,
    value: row.value,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function upsertVaultItemData(
  db: DbClient,
  data: {
    itemId: string;
    fieldKey: string;
    value: string;
  },
): Promise<VaultItemData> {
  const validFieldKey = validateVaultFieldKey(data.fieldKey);
  const existing = await getVaultItemData(db, data.itemId, validFieldKey);
  const timestamp = nowIso();
  const id = existing?.id ?? createId();

  await db.run(
    `
    INSERT INTO vault_item_data (
      id, item_id, field_key, value, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(item_id, field_key) DO UPDATE SET
      value = excluded.value,
      updated_at = excluded.updated_at
  `,
    [id, data.itemId, validFieldKey, data.value, existing?.createdAt ?? timestamp, timestamp],
  );

  return {
    id,
    itemId: data.itemId,
    fieldKey: validFieldKey,
    value: data.value,
    createdAt: existing?.createdAt ?? timestamp,
    updatedAt: timestamp,
  };
}

export async function getVaultItemData(
  db: DbClient,
  itemId: string,
  fieldKey: string,
): Promise<VaultItemData | null> {
  const row = await db.get<VaultItemDataRow>(
    'SELECT * FROM vault_item_data WHERE item_id = ? AND field_key = ?',
    [itemId, fieldKey],
  );
  return row ? mapVaultItemDataRow(row) : null;
}

export async function listVaultItemDataForItem(
  db: DbClient,
  itemId: string,
): Promise<VaultItemData[]> {
  const rows = await db.all<VaultItemDataRow>(
    'SELECT * FROM vault_item_data WHERE item_id = ? ORDER BY field_key ASC',
    [itemId],
  );
  return rows.map(mapVaultItemDataRow);
}

export async function deleteVaultItemData(
  db: DbClient,
  itemId: string,
  fieldKey: string,
): Promise<void> {
  await db.run('DELETE FROM vault_item_data WHERE item_id = ? AND field_key = ?', [
    itemId,
    fieldKey,
  ]);
}

export async function deleteAllVaultItemDataForItem(db: DbClient, itemId: string): Promise<void> {
  await db.run('DELETE FROM vault_item_data WHERE item_id = ?', [itemId]);
}

export async function countVaultItemDataRows(db: DbClient): Promise<number> {
  const row = await db.get<{ count: number }>('SELECT COUNT(*) as count FROM vault_item_data');
  return row?.count ?? 0;
}
