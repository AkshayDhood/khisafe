/**
 * Ephemeral in-memory decrypted cache for Vault items.
 *
 * Security Requirements:
 * - Decrypted data must reside only in volatile memory.
 * - Entire cache MUST be wiped immediately whenever Vault is locked.
 * - This service has zero dependencies on vaultKeyService or vaultService,
 *   breaking the circular dependency cycle.
 */

const inMemoryDecryptedCache = new Map<string, Record<string, string>>();
let cacheGeneration = 0;
const invalidationListeners = new Set<() => void>();

export function subscribeToVaultCacheInvalidation(listener: () => void): () => void {
  invalidationListeners.add(listener);
  return () => {
    invalidationListeners.delete(listener);
  };
}

/**
 * Completely clears all in-memory decrypted field data.
 * Must be called immediately upon Vault lock.
 */
export function clearDecryptedVaultCache(): void {
  cacheGeneration += 1;
  inMemoryDecryptedCache.clear();
  for (const listener of invalidationListeners) {
    listener();
  }
}

export function getVaultCacheGeneration(): number {
  return cacheGeneration;
}

/**
 * Retrieves cached decrypted fields for a Vault item, if present.
 */
export function getDecryptedVaultCache(itemId: string): Record<string, string> | undefined {
  const cached = inMemoryDecryptedCache.get(itemId);
  return cached ? { ...cached } : undefined;
}

/**
 * Caches decrypted fields for a Vault item in memory.
 */
export function setDecryptedVaultCache(itemId: string, fields: Record<string, string>): void {
  inMemoryDecryptedCache.set(itemId, { ...fields });
}

/**
 * Deletes cached decrypted fields for a specific Vault item.
 */
export function deleteDecryptedVaultCache(itemId: string): void {
  inMemoryDecryptedCache.delete(itemId);
}

/**
 * Returns the number of items currently cached in memory.
 */
export function getDecryptedVaultCacheSize(): number {
  return inMemoryDecryptedCache.size;
}
