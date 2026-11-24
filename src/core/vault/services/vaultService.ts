import type { DbClient } from '../../database/connection/adapter';
import type { VaultItem, VaultItemInput } from '../types';
import { decryptVaultField, encryptVaultField, isVaultUnlocked } from '../crypto/vaultCipher';
import {
  getVaultItemById,
  hardDeleteVaultItem,
  insertVaultItem,
  updateVaultItem,
} from '../repositories/vaultItemsRepository';
import {
  deleteAllVaultItemDataForItem,
  listVaultItemDataForItem,
  upsertVaultItemData,
} from '../repositories/vaultItemDataRepository';

// Ephemeral in-memory decrypted cache, cleared immediately on lock.
const inMemoryDecryptedCache = new Map<string, Record<string, string>>();

export function clearDecryptedVaultCache(): void {
  inMemoryDecryptedCache.clear();
}

export async function saveVaultItemWithFields(
  db: DbClient,
  itemInput: VaultItemInput,
  fields: Record<string, string>,
): Promise<VaultItem> {
  const unlocked = await isVaultUnlocked();
  if (!unlocked) {
    throw new Error('Vault is locked. Cannot encrypt or save sensitive item data.');
  }

  return db.withExclusiveTransaction(async (txDb) => {
    const item = itemInput.id
      ? await updateVaultItem(txDb, itemInput.id, itemInput)
      : await insertVaultItem(txDb, itemInput);

    for (const [fieldKey, plaintext] of Object.entries(fields)) {
      const encrypted = await encryptVaultField(item.id, fieldKey, plaintext);
      await upsertVaultItemData(txDb, {
        itemId: item.id,
        fieldKey,
        encrypted,
      });
    }

    // Update ephemeral cache
    inMemoryDecryptedCache.set(item.id, { ...fields });

    return item;
  });
}

export async function getVaultItemWithDecryptedFields(
  db: DbClient,
  id: string,
): Promise<{ item: VaultItem; fields: Record<string, string> } | null> {
  const unlocked = await isVaultUnlocked();
  if (!unlocked) {
    throw new Error('Vault is locked. Cannot decrypt sensitive item data.');
  }

  const item = await getVaultItemById(db, id);
  if (!item) return null;

  const dataRows = await listVaultItemDataForItem(db, id);
  const fields: Record<string, string> = {};

  for (const row of dataRows) {
    const plaintext = await decryptVaultField(id, row.fieldKey, {
      ciphertext: row.ciphertext,
      iv: row.iv,
      authTag: row.authTag,
      keyVersion: row.keyVersion,
      algorithm: row.algorithm,
    });
    fields[row.fieldKey] = plaintext;
  }

  inMemoryDecryptedCache.set(id, fields);

  return { item, fields };
}

export async function deleteVaultItemCompletely(db: DbClient, id: string): Promise<void> {
  inMemoryDecryptedCache.delete(id);
  await db.withExclusiveTransaction(async (txDb) => {
    await deleteAllVaultItemDataForItem(txDb, id);
    await hardDeleteVaultItem(txDb, id);
  });
}
