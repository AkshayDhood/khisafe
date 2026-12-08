import type { DbClient } from '../../database/connection/adapter';
import type { VaultKeyMetadata, VaultRecoveryInfo } from '../types';
import {
  deleteVaultKekAlias,
  generateVaultKeyMetadata,
  isVaultUnlocked,
  lockVaultCrypto,
  unlockVaultCrypto,
} from '../crypto/vaultCipher';
import {
  getActiveVaultKeyMetadata,
  insertVaultKeyMetadata,
  listAllVaultKeyMetadata,
} from '../repositories/vaultKeyMetadataRepository';
import { countVaultItemDataRows } from '../repositories/vaultItemDataRepository';
import { clearDecryptedVaultCache, getVaultCacheGeneration } from './vaultCacheService';
import { VaultError, classifyVaultError } from './vaultErrors';

const SUPPORTED_WRAPPING_ALGORITHM = 'AES-256-GCM';

/**
 * Vault Session State representation:
 * - 'not_initialized': No Vault DEK metadata exists in SQLite yet.
 * - 'auth_required': Metadata exists, but DEK has not been unwrapped/authenticated.
 * - 'unlocked': Vault DEK is unwrapped and cached in memory.
 * - 'explicitly_locked': Vault has been explicitly locked by the user or app lock.
 * - 'recovery_required': Keystore key invalidated, security upgrade required, or key metadata broken while encrypted records exist.
 */
type VaultSessionState =
  'not_initialized' | 'auth_required' | 'unlocked' | 'explicitly_locked' | 'recovery_required';

let currentSessionState: VaultSessionState = 'auth_required';
let lastVaultFailure: VaultRecoveryInfo | null = null;
let inFlightInitPromise: Promise<VaultKeyMetadata> | null = null;
let inFlightUnlockPromise: Promise<boolean> | null = null;
let inFlightLockPromise: Promise<void> | null = null;
let inFlightResetPromise: Promise<void> | null = null;
let inFlightFreshKeyGenPromise: Promise<VaultKeyMetadata> | null = null;
let unlockVersion = 0;

function markVaultUnlocked(): void {
  currentSessionState = 'unlocked';
  lastVaultFailure = null;
  unlockVersion += 1;
}

function enterVaultRecovery(failure: VaultRecoveryInfo): void {
  currentSessionState = 'recovery_required';
  lastVaultFailure = failure;
  clearDecryptedVaultCache();
}

export function getVaultSessionState(): VaultSessionState {
  return currentSessionState;
}

export function getVaultRecoveryInfo(): VaultRecoveryInfo | null {
  return lastVaultFailure;
}

export function isVaultExplicitlyLocked(): boolean {
  return currentSessionState === 'explicitly_locked';
}

export function isVaultRecoveryRequired(): boolean {
  return currentSessionState === 'recovery_required' || Boolean(lastVaultFailure?.recoveryRequired);
}

export function isVaultSessionUnlocked(): boolean {
  return currentSessionState === 'unlocked';
}

export function resetVaultSessionState(
  state: VaultSessionState = 'auth_required',
  failure: VaultRecoveryInfo | null = null,
): void {
  if (state === 'unlocked') {
    markVaultUnlocked();
    return;
  }
  if (state === 'recovery_required' && failure) {
    enterVaultRecovery(failure);
    return;
  }
  currentSessionState = state;
  lastVaultFailure = state === 'not_initialized' ? null : failure;
  clearDecryptedVaultCache();
}

function failWithRecoveryError(
  code: VaultRecoveryInfo['code'],
  kind: VaultRecoveryInfo['kind'],
  message: string,
): never {
  const err = new VaultError(code, kind, message, {
    recoveryRequired: true,
    retryable: false,
  });
  enterVaultRecovery(err.toRecoveryInfo());
  throw err;
}

function validateVaultKeyMetadataRecord(meta: VaultKeyMetadata): void {
  if (
    !Number.isInteger(meta.version) ||
    meta.version < 1 ||
    !meta.wrappedDek?.trim() ||
    !meta.wrappingIv?.trim() ||
    !meta.wrappingTag?.trim()
  ) {
    failWithRecoveryError(
      'VAULT_KEY_METADATA_INVALID',
      'metadata_invalid',
      'Vault key metadata is incomplete or corrupted. Existing encrypted Vault data was preserved.',
    );
  }
  if (meta.wrappingAlgorithm !== SUPPORTED_WRAPPING_ALGORITHM) {
    failWithRecoveryError(
      'VAULT_KEY_UNSUPPORTED',
      'metadata_unsupported',
      `Vault key wrapping algorithm "${meta.wrappingAlgorithm || 'unknown'}" is unsupported. Existing encrypted Vault data was preserved.`,
    );
  }
}

async function assertEmptyVaultBeforeKekGeneration(db: DbClient): Promise<void> {
  const [allMetadata, encryptedCount] = await Promise.all([
    listAllVaultKeyMetadata(db),
    countVaultItemDataRows(db),
  ]);
  if (allMetadata.length > 0 || encryptedCount > 0) {
    throw new VaultError(
      'VAULT_KEY_METADATA_INVALID',
      'metadata_invalid',
      'Cannot generate or replace the Vault key while Vault key metadata or encrypted Vault items still exist.',
      { recoveryRequired: true, retryable: false },
    );
  }
}

export function isVaultResetInProgress(): boolean {
  return inFlightResetPromise !== null;
}

/**
 * Generates a fresh Vault DEK and handles an orphaned/unauthenticated Keystore KEK alias ONLY when
 * SQLite has zero `vault_key_metadata` rows and zero `vault_item_data` rows.
 */
export async function generateSafeFreshVaultKeyMetadata(
  db: DbClient,
  version = 1,
): Promise<VaultKeyMetadata> {
  if (inFlightResetPromise) {
    throw new VaultError('VAULT_LOCKED', 'locked', 'Vault reset is in progress.', {
      retryable: true,
    });
  }
  if (inFlightFreshKeyGenPromise) {
    return inFlightFreshKeyGenPromise;
  }

  inFlightFreshKeyGenPromise = (async () => {
    await assertEmptyVaultBeforeKekGeneration(db);

    try {
      return await generateVaultKeyMetadata(version);
    } catch (error) {
      const classified = classifyVaultError(error);
      const shouldReplaceOrphanedAlias =
        classified.code === 'VAULT_SECURITY_UPGRADE_REQUIRED' ||
        classified.code === 'VAULT_KEY_INVALIDATED';
      if (!shouldReplaceOrphanedAlias) {
        throw error;
      }

      // Re-verify DB is still strictly empty before deleting the unused Keystore KEK alias.
      await assertEmptyVaultBeforeKekGeneration(db);
      await deleteVaultKekAlias();
      return generateVaultKeyMetadata(version);
    }
  })().finally(() => {
    inFlightFreshKeyGenPromise = null;
  });

  return inFlightFreshKeyGenPromise;
}

/**
 * Service managing Vault Key lifecycle: initialization, unlocking, and locking.
 * Serializes concurrent calls via an in-flight promise.
 */
export async function ensureVaultKeyInitialized(db: DbClient): Promise<VaultKeyMetadata> {
  if (inFlightResetPromise) {
    throw new VaultError('VAULT_LOCKED', 'locked', 'Vault reset is in progress.', {
      retryable: true,
    });
  }
  if (inFlightInitPromise) {
    return inFlightInitPromise;
  }

  inFlightInitPromise = (async () => {
    try {
      const [allMetadata, activeMetadata, encryptedCount] = await Promise.all([
        listAllVaultKeyMetadata(db),
        getActiveVaultKeyMetadata(db),
        countVaultItemDataRows(db),
      ]);

      if (allMetadata.length > 0) {
        if (!activeMetadata) {
          failWithRecoveryError(
            'VAULT_KEY_METADATA_INVALID',
            'metadata_invalid',
            'Vault key metadata has no active key. Existing encrypted Vault data was preserved.',
          );
        }
        validateVaultKeyMetadataRecord(activeMetadata);
        if (currentSessionState === 'not_initialized' || currentSessionState === 'auth_required') {
          const unlocked = await isVaultUnlocked();
          if (unlocked) {
            markVaultUnlocked();
          }
        }
        return activeMetadata;
      }

      if (encryptedCount > 0) {
        // Critical safeguard: never create a new DEK when encrypted Vault data already exists.
        failWithRecoveryError(
          'VAULT_KEY_METADATA_MISSING',
          'metadata_missing',
          'Encrypted Vault items exist without key metadata. Restore from a portable backup or reset your Vault.',
        );
      }

      // Fresh/empty Vault: generate a cryptographically random 256-bit DEK and wrap with Keystore KEK.
      const newMetadata = await generateSafeFreshVaultKeyMetadata(db, 1);
      try {
        await insertVaultKeyMetadata(db, newMetadata);
      } catch (persistError) {
        try {
          await lockVaultCrypto();
        } catch {
          // Ignore lock cleanup failure
        }
        currentSessionState = 'not_initialized';
        throw persistError;
      }
      markVaultUnlocked();
      return newMetadata;
    } finally {
      inFlightInitPromise = null;
    }
  })();

  return inFlightInitPromise;
}

export async function unlockVault(
  db: DbClient,
  options?: { fromAuthentication?: boolean } | boolean,
): Promise<boolean> {
  const fromAuthentication =
    typeof options === 'boolean' ? options : (options?.fromAuthentication ?? false);

  if (inFlightResetPromise) {
    throw new VaultError('VAULT_LOCKED', 'locked', 'Vault reset is in progress.', {
      retryable: true,
    });
  }

  if (inFlightLockPromise) {
    try {
      await inFlightLockPromise;
    } catch {
      // Ignore lock errors
    }
  }

  if (currentSessionState === 'explicitly_locked' && !fromAuthentication) {
    return false;
  }

  if (inFlightUnlockPromise) {
    return inFlightUnlockPromise;
  }

  inFlightUnlockPromise = (async () => {
    try {
      const metadata = await ensureVaultKeyInitialized(db);
      const unlocked = await unlockVaultCrypto(metadata);
      if (unlocked) {
        markVaultUnlocked();
      }
      return unlocked;
    } catch (error) {
      const info = classifyVaultError(error);
      lastVaultFailure = info;
      if (info.recoveryRequired) {
        enterVaultRecovery(info);
        try {
          await lockVaultCrypto();
        } catch {
          // Ignore lock cleanup failure
        }
      } else if (
        (info.kind === 'auth_required' || info.kind === 'locked') &&
        (fromAuthentication || currentSessionState !== 'explicitly_locked')
      ) {
        currentSessionState = 'auth_required';
      }
      throw error;
    } finally {
      inFlightUnlockPromise = null;
    }
  })();

  return inFlightUnlockPromise;
}

export async function ensureVaultUnlocked(db: DbClient): Promise<boolean> {
  if (inFlightResetPromise) {
    throw new VaultError('VAULT_LOCKED', 'locked', 'Vault reset is in progress.', {
      retryable: true,
    });
  }
  if (currentSessionState === 'explicitly_locked' || currentSessionState === 'recovery_required') {
    return false;
  }
  if (inFlightUnlockPromise || inFlightLockPromise) {
    return unlockVault(db);
  }
  const cacheGeneration = getVaultCacheGeneration();
  const previousUnlockVersion = unlockVersion;
  const alreadyUnlocked = await isVaultUnlocked();
  if (cacheGeneration !== getVaultCacheGeneration()) return false;
  if (inFlightUnlockPromise || inFlightLockPromise) return unlockVault(db);
  if (previousUnlockVersion !== unlockVersion && currentSessionState === 'unlocked') return true;
  if (alreadyUnlocked) {
    markVaultUnlocked();
    return true;
  }
  return unlockVault(db);
}

export async function lockVault(): Promise<void> {
  if (inFlightLockPromise) {
    return inFlightLockPromise;
  }

  inFlightLockPromise = (async () => {
    try {
      // 1. Immediately record explicit lock state and clear cache
      currentSessionState = 'explicitly_locked';
      clearDecryptedVaultCache();

      // 2. Await any in-flight unlock so crypto states do not race
      if (inFlightUnlockPromise) {
        try {
          await inFlightUnlockPromise;
        } catch {
          // Ignore unlock errors during lock
        }
      }

      // 3. Wipe native/software DEK memory
      await lockVaultCrypto();

      // 4. Re-enforce locked state and wipe cache again
      currentSessionState = 'explicitly_locked';
      clearDecryptedVaultCache();
    } finally {
      inFlightLockPromise = null;
    }
  })();

  return inFlightLockPromise;
}

/**
 * Deliberately deletes all Vault items, encrypted fields, and Vault key metadata after explicit
 * user confirmation, leaving all finance tables untouched, and removes the Keystore KEK alias
 * only after confirming SQLite Vault data and key metadata are completely empty.
 */
export async function resetVaultExplicitly(
  db: DbClient,
  options: { confirmed: boolean },
): Promise<void> {
  if (!options?.confirmed) {
    throw new Error('Explicit user confirmation is required to reset the Vault.');
  }

  if (inFlightResetPromise) {
    return inFlightResetPromise;
  }

  inFlightResetPromise = (async () => {
    if (inFlightInitPromise) {
      try {
        await inFlightInitPromise;
      } catch {
        // Ignore pending init failure before explicit reset
      }
    }
    if (inFlightFreshKeyGenPromise) {
      try {
        await inFlightFreshKeyGenPromise;
      } catch {
        // Ignore pending key generation failure before explicit reset
      }
    }
    if (inFlightUnlockPromise) {
      try {
        await inFlightUnlockPromise;
      } catch {
        // Ignore pending unlock failure before explicit reset
      }
    }
    if (inFlightLockPromise) {
      try {
        await inFlightLockPromise;
      } catch {
        // Ignore pending lock failure before explicit reset
      }
    }

    clearDecryptedVaultCache();
    try {
      await lockVaultCrypto();
    } catch {
      // Continue reset cleanup even if lock fails
    }

    await db.withExclusiveTransaction(async (txDb) => {
      await txDb.run('DELETE FROM vault_item_data');
      await txDb.run('DELETE FROM vault_items');
      await txDb.run('DELETE FROM vault_key_metadata');

      const [itemDataRow, itemsRow, keyMetaRow] = await Promise.all([
        txDb.get<{ count: number }>('SELECT COUNT(*) as count FROM vault_item_data'),
        txDb.get<{ count: number }>('SELECT COUNT(*) as count FROM vault_items'),
        txDb.get<{ count: number }>('SELECT COUNT(*) as count FROM vault_key_metadata'),
      ]);
      if (
        (itemDataRow?.count ?? 0) > 0 ||
        (itemsRow?.count ?? 0) > 0 ||
        (keyMetaRow?.count ?? 0) > 0
      ) {
        throw new Error('Vault reset verification failed: Vault tables were not emptied.');
      }
    });

    await deleteVaultKekAlias();
    clearDecryptedVaultCache();
    currentSessionState = 'not_initialized';
    lastVaultFailure = null;
  })().finally(() => {
    inFlightResetPromise = null;
  });

  return inFlightResetPromise;
}
