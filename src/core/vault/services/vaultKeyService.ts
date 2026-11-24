import type { DbClient } from '../../database/connection/adapter';
import type { VaultKeyMetadata } from '../types';
import {
  generateVaultKeyMetadata,
  lockVaultCrypto,
  unlockVaultCrypto,
} from '../crypto/vaultCipher';
import {
  getActiveVaultKeyMetadata,
  insertVaultKeyMetadata,
} from '../repositories/vaultKeyMetadataRepository';

/**
 * Service managing Vault Key lifecycle: initialization, unlocking, and locking.
 */
export async function ensureVaultKeyInitialized(db: DbClient): Promise<VaultKeyMetadata> {
  const existing = await getActiveVaultKeyMetadata(db);
  if (existing) {
    return existing;
  }

  // Generate a new cryptographically random 256-bit DEK, wrap with Android Keystore KEK,
  // and persist the wrapped metadata to SQLite.
  const newMetadata = await generateVaultKeyMetadata(1);
  await insertVaultKeyMetadata(db, newMetadata);
  return newMetadata;
}

export async function unlockVault(db: DbClient): Promise<boolean> {
  const metadata = await ensureVaultKeyInitialized(db);
  return unlockVaultCrypto(metadata);
}

export async function lockVault(): Promise<void> {
  await lockVaultCrypto();
}
