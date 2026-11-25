import type { DbClient } from '../../database/connection/adapter';
import type { VaultKeyMetadata } from '../types';
import {
  generateVaultKeyMetadata,
  isVaultUnlocked,
  lockVaultCrypto,
  unlockVaultCrypto,
} from '../crypto/vaultCipher';
import {
  getActiveVaultKeyMetadata,
  insertVaultKeyMetadata,
} from '../repositories/vaultKeyMetadataRepository';
import { clearDecryptedVaultCache } from './vaultCacheService';

/**
 * Vault Session State representation:
 * - 'not_initialized': No Vault DEK metadata exists in SQLite yet.
 * - 'auth_required': Metadata exists, but DEK has not been unwrapped/authenticated.
 * - 'unlocked': Vault DEK is unwrapped and cached in memory.
 * - 'explicitly_locked': Vault has been explicitly locked by the user or app lock.
 */
export type VaultSessionState =
  'not_initialized' | 'auth_required' | 'unlocked' | 'explicitly_locked';

let currentSessionState: VaultSessionState = 'auth_required';
let inFlightInitPromise: Promise<VaultKeyMetadata> | null = null;
let inFlightUnlockPromise: Promise<boolean> | null = null;
let inFlightLockPromise: Promise<void> | null = null;

export function getVaultSessionState(): VaultSessionState {
  return currentSessionState;
}

export function isVaultExplicitlyLocked(): boolean {
  return currentSessionState === 'explicitly_locked';
}

export function isVaultSessionUnlocked(): boolean {
  return currentSessionState === 'unlocked';
}

export function resetVaultSessionState(state: VaultSessionState = 'auth_required'): void {
  currentSessionState = state;
}

/**
 * Service managing Vault Key lifecycle: initialization, unlocking, and locking.
 * Serializes concurrent calls via an in-flight promise.
 */
export async function ensureVaultKeyInitialized(db: DbClient): Promise<VaultKeyMetadata> {
  if (inFlightInitPromise) {
    return inFlightInitPromise;
  }

  inFlightInitPromise = (async () => {
    try {
      const existing = await getActiveVaultKeyMetadata(db);
      if (existing) {
        if (currentSessionState === 'not_initialized' || currentSessionState === 'auth_required') {
          const unlocked = await isVaultUnlocked();
          if (unlocked) {
            currentSessionState = 'unlocked';
          }
        }
        return existing;
      }

      // Generate a new cryptographically random 256-bit DEK, wrap with Android Keystore KEK,
      // and persist the wrapped metadata to SQLite.
      const newMetadata = await generateVaultKeyMetadata(1);
      await insertVaultKeyMetadata(db, newMetadata);
      currentSessionState = 'unlocked';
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
  const fromAuth = typeof options === 'boolean' ? options : (options?.fromAuthentication ?? false);

  // If a lock operation is in flight, wait for it to cleanly finish first
  if (inFlightLockPromise) {
    try {
      await inFlightLockPromise;
    } catch {
      // Ignore lock errors during unlock wait
    }
  }

  // An explicit lock cannot be undone by arbitrary or background callers.
  // Only legitimate authentication flows may clear an explicit lock.
  if (currentSessionState === 'explicitly_locked' && !fromAuth) {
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
        currentSessionState = 'unlocked';
      }
      return unlocked;
    } finally {
      inFlightUnlockPromise = null;
    }
  })();

  return inFlightUnlockPromise;
}

export async function ensureVaultUnlocked(db: DbClient): Promise<boolean> {
  if (currentSessionState === 'explicitly_locked') {
    return false;
  }
  const alreadyUnlocked = await isVaultUnlocked();
  if (alreadyUnlocked) {
    currentSessionState = 'unlocked';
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
