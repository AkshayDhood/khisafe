import type { DbClient } from '../../database/connection/adapter';
import type { VaultItem, VaultItemInput } from '../types';
import {
  getVaultItemById,
  hardDeleteVaultItem,
  insertVaultItem,
  updateVaultItem,
} from '../repositories/vaultItemsRepository';
import {
  deleteAllVaultItemDataForItem,
  getVaultItemData,
  listVaultItemDataForItem,
  upsertVaultItemData,
} from '../repositories/vaultItemDataRepository';
import { encryptPassword } from './passwordCipher';

/**
 * Simple SQLCipher-backed Vault CRUD service.
 *
 * Non-password Vault fields are stored as ordinary values inside SQLCipher.
 * For `PASSWORD` items, the `password` field is encrypted with the static
 * cross-installation AES-256-GCM helper before database persistence and is
 * never decrypted during list/refresh/backup/restore operations.
 */
export async function saveVaultItemWithFields(
  db: DbClient,
  itemInput: VaultItemInput,
  fields: Record<string, string>,
): Promise<VaultItem> {
  const isUpdate = Boolean(itemInput.id);
  const fieldsToPersist: Record<string, string> = {};

  for (const [fieldKey, value] of Object.entries(fields)) {
    if (itemInput.type === 'PASSWORD' && fieldKey === 'password') {
      // On edit, an empty or omitted password preserves the existing ciphertext.
      if (isUpdate && value.length === 0) {
        continue;
      }
      if (value.length === 0) {
        throw new Error('Password is required.');
      }
      fieldsToPersist[fieldKey] = await encryptPassword(value);
    } else {
      fieldsToPersist[fieldKey] = value;
    }
  }

  return db.withExclusiveTransaction(async (txDb) => {
    const item = itemInput.id
      ? await updateVaultItem(txDb, itemInput.id, itemInput)
      : await insertVaultItem(txDb, itemInput);

    for (const [fieldKey, value] of Object.entries(fieldsToPersist)) {
      await upsertVaultItemData(txDb, {
        itemId: item.id,
        fieldKey,
        value,
      });
    }

    return item;
  });
}

export async function getVaultItemWithFields(
  db: DbClient,
  id: string,
): Promise<{ item: VaultItem; fields: Record<string, string> } | null> {
  const item = await getVaultItemById(db, id);
  if (!item) return null;

  const dataRows = await listVaultItemDataForItem(db, id);
  const fields: Record<string, string> = {};
  for (const row of dataRows) {
    // Never expose encrypted password ciphertext in general item reads.
    if (item.type === 'PASSWORD' && row.fieldKey === 'password') {
      continue;
    }
    fields[row.fieldKey] = row.value;
  }

  return { item, fields };
}

export async function getEncryptedVaultPassword(
  db: DbClient,
  itemId: string,
): Promise<string | null> {
  const row = await getVaultItemData(db, itemId, 'password');
  return row?.value ?? null;
}

export async function deleteVaultItemCompletely(db: DbClient, id: string): Promise<void> {
  await db.withExclusiveTransaction(async (txDb) => {
    await deleteAllVaultItemDataForItem(txDb, id);
    await hardDeleteVaultItem(txDb, id);
  });
}
