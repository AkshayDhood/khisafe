import type { DbClient } from '../../database/connection/adapter';
import type { VaultItem, VaultItemInput } from '../types';
import { decryptVaultField, encryptVaultField, isVaultUnlocked } from '../crypto/vaultCipher';
import {
  ensureVaultUnlocked,
  isVaultExplicitlyLocked,
  isVaultResetInProgress,
} from './vaultKeyService';
import {
  deleteDecryptedVaultCache,
  getDecryptedVaultCache,
  getVaultCacheGeneration,
  setDecryptedVaultCache,
} from './vaultCacheService';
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

export async function saveVaultItemWithFields(
  db: DbClient,
  itemInput: VaultItemInput,
  fields: Record<string, string>,
): Promise<VaultItem> {
  const cacheGeneration = getVaultCacheGeneration();
  if (isVaultResetInProgress()) {
    throw new Error('Vault reset is in progress.');
  }
  const explicitlyLocked = isVaultExplicitlyLocked();
  if (explicitlyLocked) {
    throw new Error('Vault is locked. Cannot encrypt or save sensitive item data.');
  }

  let unlocked = await isVaultUnlocked();
  if (!unlocked) {
    unlocked = await ensureVaultUnlocked(db);
  }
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
    if (cacheGeneration === getVaultCacheGeneration()) {
      setDecryptedVaultCache(item.id, fields);
    }

    return item;
  });
}

export async function getVaultItemWithDecryptedFields(
  db: DbClient,
  id: string,
): Promise<{ item: VaultItem; fields: Record<string, string> } | null> {
  const cacheGeneration = getVaultCacheGeneration();
  const explicitlyLocked = isVaultExplicitlyLocked();
  if (explicitlyLocked) {
    throw new Error('Vault is locked. Cannot decrypt sensitive item data.');
  }

  let unlocked = await isVaultUnlocked();
  if (!unlocked) {
    unlocked = await ensureVaultUnlocked(db);
  }
  if (!unlocked) {
    throw new Error('Vault is locked. Cannot decrypt sensitive item data.');
  }

  const item = await getVaultItemById(db, id);
  if (!item) return null;

  // Ephemeral cache hit avoids unnecessary decryption operations
  const cached = getDecryptedVaultCache(id);
  if (cached) {
    if (cacheGeneration !== getVaultCacheGeneration()) {
      throw new Error('Vault was locked while loading sensitive item data.');
    }
    return { item, fields: cached };
  }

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

  if (cacheGeneration !== getVaultCacheGeneration()) {
    throw new Error('Vault was locked while loading sensitive item data.');
  }
  setDecryptedVaultCache(id, fields);

  return { item, fields };
}

export async function deleteVaultItemCompletely(db: DbClient, id: string): Promise<void> {
  if (isVaultResetInProgress()) {
    throw new Error('Vault reset is in progress.');
  }
  deleteDecryptedVaultCache(id);
  await db.withExclusiveTransaction(async (txDb) => {
    await deleteAllVaultItemDataForItem(txDb, id);
    await hardDeleteVaultItem(txDb, id);
  });
}
