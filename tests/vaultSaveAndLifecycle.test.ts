import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import type { DbClient } from '../src/core/database/connection/adapter';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import {
  ensureVaultUnlocked,
  getVaultSessionState,
  isVaultExplicitlyLocked,
  lockVault,
  resetVaultSessionState,
  unlockVault,
} from '../src/core/vault/services/vaultKeyService';
import {
  getVaultItemWithDecryptedFields,
  saveVaultItemWithFields,
} from '../src/core/vault/services/vaultService';
import {
  clearDecryptedVaultCache,
  getDecryptedVaultCache,
  getDecryptedVaultCacheSize,
  setDecryptedVaultCache,
} from '../src/core/vault/services/vaultCacheService';
import {
  isVaultUnlocked,
  resetVaultCipherDriver,
  setVaultCipherDriver,
  type VaultCipherDriver,
} from '../src/core/vault/crypto/vaultCipher';
import {
  getVaultSetting,
  setVaultSetting,
} from '../src/core/vault/repositories/vaultSettingsRepository';
import { listVaultItems } from '../src/core/vault/repositories/vaultItemsRepository';
import { listVaultItemDataForItem } from '../src/core/vault/repositories/vaultItemDataRepository';

declare const require: any;
declare const process: any;

describe('Vault Save, Authentication Lifecycle, and Acyclic Architecture', () => {
  let db: DbClient;

  beforeEach(async () => {
    jest.clearAllMocks();
    await lockVault();
    clearDecryptedVaultCache();
    resetVaultSessionState('auth_required');

    db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
  });

  // Scenario 1: Clean startup without authentication requirement allows save after unlock.
  it('1. clean startup without authentication requirement allows save after unlock', async () => {
    // In an environment where authentication is satisfied at startup
    resetVaultSessionState('auth_required');

    // Unlock with authenticated flow
    const unlocked = await unlockVault(db, { fromAuthentication: true });
    expect(unlocked).toBe(true);
    expect(await isVaultUnlocked()).toBe(true);
    expect(isVaultExplicitlyLocked()).toBe(false);
    expect(getVaultSessionState()).toBe('unlocked');

    // Saving note succeeds
    const item = await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Startup Note', categoryId: null },
      { content: 'Startup secret note' },
    );

    expect(item.id).toBeDefined();
    expect(item.title).toBe('Startup Note');

    // Verify persisted rows in SQLite
    const items = await listVaultItems(db, {});
    expect(items.some((i) => i.id === item.id)).toBe(true);

    const dataRows = await listVaultItemDataForItem(db, item.id);
    expect(dataRows.length).toBe(1);
    expect(dataRows[0].fieldKey).toBe('content');
    expect(dataRows[0].ciphertext).toBeDefined();
    expect(dataRows[0].ciphertext).not.toBe('Startup secret note');
  });

  // Scenario 2: Clean startup with biometric requirement requires authentication before save.
  it('2. clean startup with biometric requirement requires authentication before save', async () => {
    // App launches with biometric requirement enforced
    await lockVault();
    expect(isVaultExplicitlyLocked()).toBe(true);
    expect(getVaultSessionState()).toBe('explicitly_locked');

    // Attempting to save without prior unlock fails closed
    await expect(
      saveVaultItemWithFields(
        db,
        { type: 'NOTE', title: 'Premature Note', categoryId: null },
        { content: 'Should fail' },
      ),
    ).rejects.toThrow('Vault is locked. Cannot encrypt or save sensitive item data.');

    // Attempting unauthenticated unlock fails
    expect(await unlockVault(db, { fromAuthentication: false })).toBe(false);

    // Now user performs biometric authentication
    const authSucceeded = await unlockVault(db, { fromAuthentication: true });
    expect(authSucceeded).toBe(true);
    expect(getVaultSessionState()).toBe('unlocked');
    expect(await isVaultUnlocked()).toBe(true);

    // Save now succeeds
    const saved = await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Post-Auth Note', categoryId: null },
      { content: 'Authorized secret' },
    );
    expect(saved.id).toBeDefined();
  });

  // Scenario 3: Explicit lock transitions state to 'explicitly_locked' and prevents save.
  it('3. explicit lock transitions state to explicitly_locked and prevents save', async () => {
    // Unlock first
    await unlockVault(db, { fromAuthentication: true });
    expect(getVaultSessionState()).toBe('unlocked');

    // Explicitly lock the vault
    await lockVault();

    expect(getVaultSessionState()).toBe('explicitly_locked');
    expect(isVaultExplicitlyLocked()).toBe(true);
    expect(await isVaultUnlocked()).toBe(false);

    // Save must fail closed
    await expect(
      saveVaultItemWithFields(
        db,
        { type: 'NOTE', title: 'Locked Note', categoryId: null },
        { content: 'Must not save' },
      ),
    ).rejects.toThrow('Vault is locked. Cannot encrypt or save sensitive item data.');
  });

  // Scenario 4: Save attempt while explicitly locked throws exact error and writes nothing.
  it('4. save attempt while explicitly locked throws exact error and writes nothing', async () => {
    await unlockVault(db, { fromAuthentication: true });
    const initialItems = await listVaultItems(db, {});
    const initialCount = initialItems.length;

    await lockVault();
    expect(isVaultExplicitlyLocked()).toBe(true);

    // Attempt save while explicitly locked
    await expect(
      saveVaultItemWithFields(
        db,
        { type: 'PASSWORD', title: 'Blocked Account', categoryId: null },
        { password: 'BlockedPassword123!' },
      ),
    ).rejects.toThrow('Vault is locked. Cannot encrypt or save sensitive item data.');

    // Verify absolutely nothing was written to the database tables
    const postItems = await listVaultItems(db, {});
    expect(postItems.length).toBe(initialCount);
    expect(postItems.some((i) => i.title === 'Blocked Account')).toBe(false);
  });

  // Scenario 5: Unlock after explicit lock restores save ability.
  it('5. unlock after explicit lock restores save ability', async () => {
    // 1. Initial lock
    await lockVault();
    expect(isVaultExplicitlyLocked()).toBe(true);

    // 2. User authenticates and unlocks
    const unlocked = await unlockVault(db, { fromAuthentication: true });
    expect(unlocked).toBe(true);
    expect(isVaultExplicitlyLocked()).toBe(false);
    expect(getVaultSessionState()).toBe('unlocked');
    expect(await isVaultUnlocked()).toBe(true);

    // 3. Save password
    const item = await saveVaultItemWithFields(
      db,
      { type: 'PASSWORD', title: 'GitHub Personal Access', categoryId: null },
      { username: 'developer@example.com', password: 'ghp_secretToken2026' },
    );

    expect(item.id).toBeDefined();

    // 4. Retrieve and verify decrypted fields
    const decrypted = await getVaultItemWithDecryptedFields(db, item.id);
    expect(decrypted?.fields.username).toBe('developer@example.com');
    expect(decrypted?.fields.password).toBe('ghp_secretToken2026');
  });

  // Scenario 6: App backgrounding behavior under configured lock timeout.
  it('6. app backgrounding behavior under configured lock timeout', async () => {
    // Configure auto-lock timeout setting in vault_settings
    await setVaultSetting(db, 'vault_auto_lock_minutes', '5');
    const autoLockMinutesStr = await getVaultSetting(db, 'vault_auto_lock_minutes');
    expect(autoLockMinutesStr).toBe('5');
    const autoLockMs = parseInt(autoLockMinutesStr!, 10) * 60 * 1000;

    // Simulate unlocked state
    await unlockVault(db, { fromAuthentication: true });
    expect(await isVaultUnlocked()).toBe(true);

    // Function simulating background check with elapsed time
    const evaluateBackgroundTimeout = async (
      backgroundTimestamp: number,
      currentTimestamp: number,
    ) => {
      const elapsed = currentTimestamp - backgroundTimestamp;
      if (elapsed >= autoLockMs) {
        await lockVault();
      }
    };

    // Sub-case A: Elapsed time is within timeout (e.g. 2 minutes) -> Should remain unlocked
    const bgTime1 = 100000;
    await evaluateBackgroundTimeout(bgTime1, bgTime1 + 2 * 60 * 1000);
    expect(isVaultExplicitlyLocked()).toBe(false);
    expect(await isVaultUnlocked()).toBe(true);

    // Sub-case B: Elapsed time exceeds timeout (e.g. 6 minutes) -> Should lock
    await evaluateBackgroundTimeout(bgTime1, bgTime1 + 6 * 60 * 1000);
    expect(isVaultExplicitlyLocked()).toBe(true);
    expect(await isVaultUnlocked()).toBe(false);
    expect(getVaultSessionState()).toBe('explicitly_locked');
  });

  // Scenario 7: Repeated rapid unlock calls do not cause race conditions or corrupt session state.
  it('7. repeated rapid unlock calls do not cause race conditions or corrupt session state', async () => {
    // Fire 10 concurrent unlock calls simultaneously
    const unlockPromises = Array.from({ length: 10 }, () =>
      unlockVault(db, { fromAuthentication: true }),
    );

    const results = await Promise.all(unlockPromises);

    // All should resolve to true without crashing or race condition
    expect(results.every((r) => r === true)).toBe(true);
    expect(getVaultSessionState()).toBe('unlocked');
    expect(await isVaultUnlocked()).toBe(true);

    // Interleaved rapid lock and unlock sequence
    const interleaveTest = async () => {
      const p1 = lockVault();
      const p2 = unlockVault(db, { fromAuthentication: true });
      await Promise.all([p1, p2]);
    };

    await expect(interleaveTest()).resolves.not.toThrow();
  });

  // Scenario 8: In-memory decrypted cache is cleared on lock and populated on read.
  it('8. in-memory decrypted cache is cleared on lock and populated on read', async () => {
    await unlockVault(db, { fromAuthentication: true });

    // Save item
    const item = await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Cached Note', categoryId: null },
      { content: 'Super secret cached payload' },
    );

    // Cache should be populated on save
    expect(getDecryptedVaultCache(item.id)).toEqual({
      content: 'Super secret cached payload',
    });
    expect(getDecryptedVaultCacheSize()).toBeGreaterThanOrEqual(1);

    // Read item (cache hit)
    const read1 = await getVaultItemWithDecryptedFields(db, item.id);
    expect(read1?.fields.content).toBe('Super secret cached payload');

    // Explicit lock clears the entire ephemeral cache
    await lockVault();
    expect(getDecryptedVaultCache(item.id)).toBeUndefined();
    expect(getDecryptedVaultCacheSize()).toBe(0);

    // Unlock and read again: cache should be re-populated on decrypt
    await unlockVault(db, { fromAuthentication: true });
    expect(getDecryptedVaultCache(item.id)).toBeUndefined();

    const read2 = await getVaultItemWithDecryptedFields(db, item.id);
    expect(read2?.fields.content).toBe('Super secret cached payload');
    expect(getDecryptedVaultCache(item.id)).toEqual({
      content: 'Super secret cached payload',
    });
  });

  // Scenario 9: Birthday save with encrypted metadata succeeds when unlocked.
  it('9. birthday save with encrypted metadata succeeds when unlocked', async () => {
    await unlockVault(db, { fromAuthentication: true });

    const birthdayItem = await saveVaultItemWithFields(
      db,
      {
        type: 'BIRTHDAY',
        title: 'Alice Birthday',
        categoryId: null,
      },
      {
        birth_date: '1995-04-12',
        reminder_enabled: '1',
        reminder_days_before: '3',
      },
    );

    expect(birthdayItem.id).toBeDefined();
    expect(birthdayItem.type).toBe('BIRTHDAY');
    expect(birthdayItem.title).toBe('Alice Birthday');

    // Verify SQLite ciphertext storage
    const dataRows = await listVaultItemDataForItem(db, birthdayItem.id);
    expect(dataRows.length).toBe(3);
    const keys = dataRows.map((r) => r.fieldKey).sort();
    expect(keys).toEqual(['birth_date', 'reminder_days_before', 'reminder_enabled']);

    // None of the ciphertexts should match plaintext
    for (const row of dataRows) {
      expect(row.ciphertext).not.toBe('1995-04-12');
      expect(row.ciphertext).not.toBe('1');
      expect(row.ciphertext).not.toBe('3');
    }

    // Read back decrypted fields
    const decrypted = await getVaultItemWithDecryptedFields(db, birthdayItem.id);
    expect(decrypted?.fields.birth_date).toBe('1995-04-12');
    expect(decrypted?.fields.reminder_enabled).toBe('1');
    expect(decrypted?.fields.reminder_days_before).toBe('3');
  });

  // Scenario 10: Circular dependency check passes (no cycles between keyService, vaultService, vaultCipher, cacheService).
  it('10. circular dependency check passes (no cycles between keyService, vaultService, vaultCipher, cacheService)', () => {
    const fs = require('fs');
    const path = require('path');
    const servicesDir = path.resolve(process.cwd(), 'src/core/vault/services');
    const cryptoDir = path.resolve(process.cwd(), 'src/core/vault/crypto');

    const cacheServiceSource = fs.readFileSync(
      path.join(servicesDir, 'vaultCacheService.ts'),
      'utf8',
    );
    const keyServiceSource = fs.readFileSync(path.join(servicesDir, 'vaultKeyService.ts'), 'utf8');
    const vaultServiceSource = fs.readFileSync(path.join(servicesDir, 'vaultService.ts'), 'utf8');
    const vaultCipherSource = fs.readFileSync(path.join(cryptoDir, 'vaultCipher.ts'), 'utf8');

    // Rule A: vaultCacheService must NOT import vaultKeyService, vaultService, or vaultCipher
    expect(cacheServiceSource).not.toMatch(/from\s+['"].*vaultKeyService['"]/);
    expect(cacheServiceSource).not.toMatch(/from\s+['"].*vaultService['"]/);
    expect(cacheServiceSource).not.toMatch(/from\s+['"].*vaultCipher['"]/);

    // Rule B: vaultKeyService must NOT import vaultService
    expect(keyServiceSource).not.toMatch(/from\s+['"].*vaultService['"]/);

    // Rule C: vaultCipher must NOT import vaultKeyService, vaultService, or vaultCacheService
    expect(vaultCipherSource).not.toMatch(/from\s+['"].*vaultKeyService['"]/);
    expect(vaultCipherSource).not.toMatch(/from\s+['"].*vaultService['"]/);
    expect(vaultCipherSource).not.toMatch(/from\s+['"].*vaultCacheService['"]/);

    // Rule D: vaultService imports vaultKeyService and vaultCacheService, which is a strictly acyclic DAG:
    // vaultService -> vaultKeyService -> vaultCacheService
    // vaultService -> vaultCacheService
    expect(vaultServiceSource).toMatch(/from\s+['"].*vaultKeyService['"]/);
    expect(vaultServiceSource).toMatch(/from\s+['"].*vaultCacheService['"]/);
    expect(keyServiceSource).toMatch(/from\s+['"].*vaultCacheService['"]/);
  });

  // Scenario 11: Lock clears DEK and cache simultaneously.
  it('11. lock clears DEK and cache simultaneously', async () => {
    await unlockVault(db, { fromAuthentication: true });
    expect(await isVaultUnlocked()).toBe(true);

    // Seed cache
    setDecryptedVaultCache('test-item-1', { secret: 'top_secret_value' });
    expect(getDecryptedVaultCacheSize()).toBe(1);

    // Execute lock
    await lockVault();

    // Verify both DEK and cache are cleared simultaneously
    expect(await isVaultUnlocked()).toBe(false);
    expect(getDecryptedVaultCacheSize()).toBe(0);
    expect(getDecryptedVaultCache('test-item-1')).toBeUndefined();
    expect(isVaultExplicitlyLocked()).toBe(true);
    expect(getVaultSessionState()).toBe('explicitly_locked');
  });

  // Scenario 12: Failed authentication leaves Vault locked and does not permit save.
  it('12. failed authentication leaves Vault locked and does not permit save', async () => {
    await lockVault();
    expect(isVaultExplicitlyLocked()).toBe(true);

    // Attempting unauthenticated unlock (e.g. background sync or user cancel)
    const unlockResult = await unlockVault(db, { fromAuthentication: false });
    expect(unlockResult).toBe(false);

    // Vault remains locked
    expect(isVaultExplicitlyLocked()).toBe(true);
    expect(await isVaultUnlocked()).toBe(false);
    expect(getVaultSessionState()).toBe('explicitly_locked');

    // Save must fail closed
    await expect(
      saveVaultItemWithFields(
        db,
        { type: 'NOTE', title: 'Unauthorized', categoryId: null },
        { content: 'Data must be blocked' },
      ),
    ).rejects.toThrow('Vault is locked. Cannot encrypt or save sensitive item data.');

    // Reading must also fail closed
    await expect(getVaultItemWithDecryptedFields(db, 'any-id')).rejects.toThrow(
      'Vault is locked. Cannot decrypt sensitive item data.',
    );
  });

  // Scenario 13: ensureVaultUnlocked cannot unlock an explicitly locked vault
  it('13. ensureVaultUnlocked cannot unlock an explicitly locked vault', async () => {
    await lockVault();
    expect(isVaultExplicitlyLocked()).toBe(true);

    const result = await ensureVaultUnlocked(db);

    expect(result).toBe(false);
    expect(isVaultExplicitlyLocked()).toBe(true);
    expect(await isVaultUnlocked()).toBe(false);
  });

  // Scenario 14: ensureVaultUnlocked cannot bypass authentication when native fails
  it('14. ensureVaultUnlocked cannot bypass authentication when native driver fails', async () => {
    resetVaultSessionState('auth_required');

    const unauthenticatedDriver: VaultCipherDriver = {
      isVaultUnlocked: async () => false,
      generateVaultKeyMetadata: async () => {
        throw new Error('VAULT_NOT_AUTHENTICATED');
      },
      unlockVaultCrypto: async () => {
        throw new Error('VAULT_NOT_AUTHENTICATED');
      },
      lockVaultCrypto: async () => {},
      encryptVaultField: async () => {
        throw new Error('VAULT_LOCKED');
      },
      decryptVaultField: async () => {
        throw new Error('VAULT_LOCKED');
      },
      getVaultKeyStatus: async () => null,
    };

    setVaultCipherDriver(unauthenticatedDriver);

    try {
      await expect(ensureVaultUnlocked(db)).rejects.toThrow('VAULT_NOT_AUTHENTICATED');
      await expect(
        saveVaultItemWithFields(
          db,
          { type: 'NOTE', title: 'Unauthenticated Save Attempt', categoryId: null },
          { content: 'secret' },
        ),
      ).rejects.toThrow();
    } finally {
      resetVaultCipherDriver();
    }
  });

  // Scenario 15: saveVaultItemWithFields fails when activeDek remains null
  it('15. saveVaultItemWithFields fails and does not save sensitive data when activeDek remains null', async () => {
    resetVaultSessionState('auth_required');

    // Driver where unlock returns false and activeDek stays null
    const lockedDriver: VaultCipherDriver = {
      isVaultUnlocked: async () => false,
      generateVaultKeyMetadata: async () => {
        return {
          version: 1,
          wrappedDek: 'wrapped',
          wrappingAlgorithm: 'AES-256-GCM',
          wrappingIv: 'iv',
          wrappingTag: 'tag',
          createdAt: new Date().toISOString(),
          status: 'active',
        };
      },
      unlockVaultCrypto: async () => false, // fails to unlock
      lockVaultCrypto: async () => {},
      encryptVaultField: async () => {
        throw new Error('Vault is locked. Cannot encrypt payload.');
      },
      decryptVaultField: async () => {
        throw new Error('Vault is locked. Cannot decrypt payload.');
      },
      getVaultKeyStatus: async () => null,
    };

    setVaultCipherDriver(lockedDriver);

    try {
      await expect(
        saveVaultItemWithFields(
          db,
          { type: 'NOTE', title: 'Locked DEK Test', categoryId: null },
          { content: 'should_not_save' },
        ),
      ).rejects.toThrow('Vault is locked. Cannot encrypt or save sensitive item data.');

      const items = await listVaultItems(db);
      expect(items.length).toBe(0);
    } finally {
      resetVaultCipherDriver();
    }
  });
});
