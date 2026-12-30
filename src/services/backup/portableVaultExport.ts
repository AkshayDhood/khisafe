import type { DbClient } from '../../core/database/connection/adapter';
import {
  classifyVaultError,
  decryptVaultField,
  getActiveVaultKeyMetadata,
  isVaultExplicitlyLocked,
  isVaultUnlocked,
  resetVaultSessionState,
  unlockVaultCrypto,
  type VaultItemDataRow,
  type VaultItemRow,
  type VaultItemType,
} from '../../core/vault';
import { BackupRequiresVaultUnlockError, type PortableVaultItem } from './backupTypes';

export async function exportPortableVaultItems(db: DbClient): Promise<PortableVaultItem[]> {
  const vaultItems = await db.all<VaultItemRow>(
    'SELECT * FROM vault_items ORDER BY created_at ASC, id ASC',
  );
  const vaultDataRows = await db.all<VaultItemDataRow>(
    'SELECT * FROM vault_item_data ORDER BY item_id ASC, field_key ASC',
  );

  if (vaultItems.length === 0 && vaultDataRows.length === 0) {
    return [];
  }

  if (isVaultExplicitlyLocked()) {
    throw new BackupRequiresVaultUnlockError(
      'Vault is locked. Unlock your Vault before creating a full backup.',
    );
  }

  const itemIds = new Set(vaultItems.map((item) => item.id));
  for (const row of vaultDataRows) {
    if (!itemIds.has(row.item_id)) {
      throw new Error(
        `Vault data integrity error: encrypted field "${row.field_key}" references missing item "${row.item_id}".`,
      );
    }
  }

  const activeKey = await getActiveVaultKeyMetadata(db);
  let unlocked = await isVaultUnlocked();
  if (!unlocked) {
    if (!activeKey) {
      throw new Error(
        'Vault encryption key metadata is missing. Cannot decrypt Vault data for backup.',
      );
    }
    try {
      unlocked = await unlockVaultCrypto(activeKey);
    } catch (cause) {
      const vaultError = classifyVaultError(cause);
      if (vaultError.kind === 'auth_required' || vaultError.kind === 'locked') {
        throw new BackupRequiresVaultUnlockError(
          `Vault could not be unlocked for backup: ${
            cause instanceof Error ? cause.message : 'unlock failed'
          }`,
        );
      }
      throw new Error(
        `Vault could not be unlocked for backup: ${
          cause instanceof Error ? cause.message : 'unlock failed'
        }`,
      );
    }
    if (!unlocked) {
      throw new BackupRequiresVaultUnlockError(
        'Vault could not be unlocked. Unlock your Vault before creating a backup.',
      );
    }
    resetVaultSessionState('unlocked');
  }

  const fieldsByItem = new Map<string, Record<string, string>>();
  for (const row of vaultDataRows) {
    let plaintext: string;
    try {
      plaintext = await decryptVaultField(row.item_id, row.field_key, {
        ciphertext: row.ciphertext,
        iv: row.iv,
        authTag: row.auth_tag,
        keyVersion: row.key_version,
        algorithm: row.algorithm,
      });
    } catch (cause) {
      throw new Error(
        `Failed to decrypt Vault field "${row.field_key}" for item "${row.item_id}": ${
          cause instanceof Error ? cause.message : 'decryption failed'
        }`,
      );
    }
    const itemFields = fieldsByItem.get(row.item_id) ?? {};
    itemFields[row.field_key] = plaintext;
    fieldsByItem.set(row.item_id, itemFields);
  }

  return vaultItems.map((item) => ({
    id: item.id,
    type: item.type as VaultItemType,
    title: item.title,
    category_id: item.category_id ?? null,
    is_archived: item.is_archived ?? 0,
    is_deleted: item.is_deleted ?? 0,
    deleted_at: item.deleted_at ?? null,
    created_at: item.created_at,
    updated_at: item.updated_at,
    fields: fieldsByItem.get(item.id) ?? {},
  }));
}
