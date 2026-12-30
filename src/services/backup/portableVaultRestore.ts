import type { DbClient } from '../../core/database/connection/adapter';
import {
  classifyVaultError,
  encryptVaultField,
  generateSafeFreshVaultKeyMetadata,
  isVaultExplicitlyLocked,
  isVaultUnlocked,
  listAllVaultKeyMetadata,
  lockVaultCrypto,
  resetVaultSessionState,
  unlockVaultCrypto,
  type VaultCategoryRow,
  type VaultItemDataRow,
  type VaultItemRow,
  type VaultKeyMetadata,
  type VaultSettingRow,
} from '../../core/vault';
import { createId } from '../../shared/utils/ids';
import { ValidationError } from '../../shared/utils/validation';
import { BackupRequiresVaultUnlockError, type BackupPayload } from './backupTypes';

export type PreparedVaultRestore = {
  shouldRestoreVault: boolean;
  categories: VaultCategoryRow[];
  items: VaultItemRow[];
  encryptedDataRows: VaultItemDataRow[];
  settings: VaultSettingRow[];
  freshKeyMetadata: VaultKeyMetadata | null;
};

export async function prepareVaultRestore(
  db: DbClient,
  backup: BackupPayload,
  replaceMode = false,
): Promise<PreparedVaultRestore> {
  const hasVaultPayload =
    replaceMode ||
    (backup.data.vault_items_portable?.length ?? 0) > 0 ||
    (backup.data.vault_categories?.length ?? 0) > 0 ||
    (backup.data.vault_settings?.length ?? 0) > 0;

  if (!hasVaultPayload) {
    return {
      shouldRestoreVault: false,
      categories: [],
      items: [],
      encryptedDataRows: [],
      settings: [],
      freshKeyMetadata: null,
    };
  }

  const allKeyMeta = await listAllVaultKeyMetadata(db);
  const activeKeyMeta =
    allKeyMeta.filter((key) => key.status === 'active').sort((a, b) => b.version - a.version)[0] ??
    null;
  const existingDataRow = await db.get<{ count: number }>(
    'SELECT COUNT(*) AS count FROM vault_item_data',
  );
  const existingDataCount = existingDataRow?.count ?? 0;

  if (existingDataCount > 0 && !activeKeyMeta) {
    throw new Error(
      'Vault recovery required: existing encrypted Vault records exist, but active key metadata is missing. Existing Vault data was preserved.',
    );
  }
  if (allKeyMeta.length > 0 && !activeKeyMeta) {
    throw new Error(
      'Vault recovery required: existing Vault key metadata has no active key. Existing Vault key metadata was preserved.',
    );
  }

  if (isVaultExplicitlyLocked()) {
    throw new BackupRequiresVaultUnlockError(
      'Vault is locked. Unlock your Vault before restoring Vault data.',
    );
  }

  let wasDestUnlocked = await isVaultUnlocked();
  if (activeKeyMeta && !wasDestUnlocked) {
    let unlocked = false;
    try {
      unlocked = await unlockVaultCrypto(activeKeyMeta);
    } catch (cause) {
      const info = classifyVaultError(cause);
      if (info.recoveryRequired) {
        resetVaultSessionState('recovery_required', info);
      }
      throw new Error(
        `Vault recovery or authentication required: existing Vault key could not be unlocked (${
          cause instanceof Error ? cause.message : 'unlock failed'
        }). Existing Vault data and key metadata were preserved.`,
      );
    }
    if (!unlocked) {
      throw new ValidationError(
        'Vault authentication is required before restoring Vault data. Existing Vault data was preserved.',
      );
    }
    resetVaultSessionState('unlocked');
    wasDestUnlocked = true;
  }

  const portableItems = backup.data.vault_items_portable ?? [];

  let freshKeyMetadata: VaultKeyMetadata | null = null;
  if (!activeKeyMeta && portableItems.length > 0) {
    freshKeyMetadata = await generateSafeFreshVaultKeyMetadata(db, 1);
  }

  const itemRows: VaultItemRow[] = [];
  const encryptedDataRows: VaultItemDataRow[] = [];

  try {
    for (const item of portableItems) {
      itemRows.push({
        id: item.id,
        type: item.type,
        title: item.title.trim(),
        category_id: item.category_id ?? null,
        is_archived: item.is_archived ?? 0,
        is_deleted: item.is_deleted ?? 0,
        deleted_at: item.deleted_at ?? null,
        created_at: item.created_at,
        updated_at: item.updated_at,
      });

      for (const [fieldKey, plaintext] of Object.entries(item.fields)) {
        const encrypted = await encryptVaultField(item.id, fieldKey, plaintext);
        encryptedDataRows.push({
          id: createId(),
          item_id: item.id,
          field_key: fieldKey,
          ciphertext: encrypted.ciphertext,
          iv: encrypted.iv,
          auth_tag: encrypted.authTag,
          key_version: encrypted.keyVersion,
          algorithm: encrypted.algorithm,
          created_at: item.created_at,
          updated_at: item.updated_at,
        });
      }
    }
  } catch (cause) {
    if (freshKeyMetadata) {
      try {
        await lockVaultCrypto();
      } catch {
        // Ignore lock cleanup error
      }
      resetVaultSessionState('auth_required');
    }
    throw new Error(
      `Vault restore aborted while encrypting imported fields: ${
        cause instanceof Error ? cause.message : 'encryption failed'
      }`,
    );
  }

  return {
    shouldRestoreVault: true,
    categories: backup.data.vault_categories ?? [],
    items: itemRows,
    encryptedDataRows,
    settings: backup.data.vault_settings ?? [],
    freshKeyMetadata,
  };
}
