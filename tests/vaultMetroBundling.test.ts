import { afterAll, describe, expect, it } from '@jest/globals';
import {
  decryptVaultField,
  encryptVaultField,
  generateVaultKeyMetadata,
  getVaultKeyStatus,
  isVaultUnlocked,
  lockVaultCrypto,
  resetVaultCipherDriver,
  setVaultCipherDriver,
  unlockVaultCrypto,
  type VaultCipherDriver,
} from '../src/core/vault/crypto/vaultCipher';
import { softwareVaultDriver } from './mocks/softwareVaultCipher';

declare const require: any;
declare const __dirname: string;

const fs = require('fs');
const path = require('path');

describe('Vault Metro bundling & security isolation', () => {
  afterAll(() => {
    // Restore the software test driver after completing isolation tests
    setVaultCipherDriver(softwareVaultDriver);
  });

  it('ensures no production Vault files import Node crypto or node:crypto', () => {
    const vaultDir = path.resolve(__dirname, '../src/core/vault');

    function scanDir(dir: string): string[] {
      const files: string[] = [];
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          files.push(...scanDir(fullPath));
        } else if (entry.isFile() && (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx'))) {
          files.push(fullPath);
        }
      }
      return files;
    }

    const vaultFiles = scanDir(vaultDir);
    expect(vaultFiles.length).toBeGreaterThan(5);

    for (const file of vaultFiles) {
      const content = fs.readFileSync(file, 'utf8');
      const relativePath = path.relative(path.resolve(__dirname, '..'), file);

      expect({
        file: relativePath,
        importsNodeCrypto:
          /require\(['"](node:)?crypto['"]\)/.test(content) ||
          /from ['"](node:)?crypto['"]/.test(content),
      }).toEqual({
        file: relativePath,
        importsNodeCrypto: false,
      });
    }
  });

  it('ensures softwareVaultCipher does not exist in src/core/vault and is never imported', () => {
    const softwareCipherPath = path.resolve(
      __dirname,
      '../src/core/vault/crypto/softwareVaultCipher.ts',
    );
    expect(fs.existsSync(softwareCipherPath)).toBe(false);

    const vaultDir = path.resolve(__dirname, '../src/core/vault');
    function scanDir(dir: string): string[] {
      const files: string[] = [];
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          files.push(...scanDir(fullPath));
        } else if (entry.isFile() && (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx'))) {
          files.push(fullPath);
        }
      }
      return files;
    }

    const vaultFiles = scanDir(vaultDir);
    for (const file of vaultFiles) {
      const content = fs.readFileSync(file, 'utf8');
      const relativePath = path.relative(path.resolve(__dirname, '..'), file);
      expect({
        file: relativePath,
        importsSoftwareCipher: /softwareVaultCipher/.test(content),
      }).toEqual({
        file: relativePath,
        importsSoftwareCipher: false,
      });
    }
  });

  it('fails closed when native Keystore module is unavailable in default driver', async () => {
    // Reset to default native driver (in test environment, KhisafeAuthModule is unavailable)
    resetVaultCipherDriver();

    const expectedError =
      'Native Android Keystore Vault encryption module (KhisafeAuthModule) is unavailable. ' +
      'Software encryption fallback is strictly prohibited on Android. Failing closed.';

    await expect(isVaultUnlocked()).rejects.toThrow(expectedError);
    await expect(generateVaultKeyMetadata(1)).rejects.toThrow(expectedError);
    await expect(
      unlockVaultCrypto({
        version: 1,
        wrappedDek: 'test',
        wrappingAlgorithm: 'AES-256-GCM',
        wrappingIv: 'test',
        wrappingTag: 'test',
        createdAt: '2026-01-01',
        status: 'active',
      }),
    ).rejects.toThrow(expectedError);
    await expect(encryptVaultField('item-1', 'field', 'data')).rejects.toThrow(expectedError);
    await expect(
      decryptVaultField('item-1', 'field', {
        ciphertext: 'abc',
        iv: 'def',
        authTag: 'ghi',
        keyVersion: 1,
        algorithm: 'AES-256-GCM',
      }),
    ).rejects.toThrow(expectedError);
    await expect(getVaultKeyStatus()).rejects.toThrow(expectedError);

    // lockVaultCrypto safe no-op when native module unavailable
    await expect(lockVaultCrypto()).resolves.toBeUndefined();
  });

  it('allows custom VaultCipherDriver injection and behaves accordingly', async () => {
    let customUnlocked = false;
    const customDriver: VaultCipherDriver = {
      isVaultUnlocked: async () => customUnlocked,
      generateVaultKeyMetadata: async (v = 1) => ({
        version: v,
        wrappedDek: 'custom-dek',
        wrappingAlgorithm: 'AES-256-GCM',
        wrappingIv: 'custom-iv',
        wrappingTag: 'custom-tag',
        createdAt: new Date().toISOString(),
        status: 'active',
      }),
      unlockVaultCrypto: async () => {
        customUnlocked = true;
        return true;
      },
      lockVaultCrypto: async () => {
        customUnlocked = false;
      },
      encryptVaultField: async () => ({
        ciphertext: 'custom-cipher',
        iv: 'custom-iv',
        authTag: 'custom-tag',
        keyVersion: 1,
        algorithm: 'AES-256-GCM',
      }),
      decryptVaultField: async () => 'custom-decrypted',
      getVaultKeyStatus: async () => ({
        isUnlocked: customUnlocked,
        hasActiveKey: true,
        activeVersion: 1,
        kekAlias: 'custom-kek',
      }),
    };

    setVaultCipherDriver(customDriver);

    expect(await isVaultUnlocked()).toBe(false);
    expect(
      await unlockVaultCrypto({
        version: 1,
        wrappedDek: '',
        wrappingAlgorithm: 'AES-256-GCM',
        wrappingIv: '',
        wrappingTag: '',
        createdAt: '',
        status: 'active',
      }),
    ).toBe(true);
    expect(await isVaultUnlocked()).toBe(true);

    const enc = await encryptVaultField('item', 'f', 'text');
    expect(enc.ciphertext).toBe('custom-cipher');

    const dec = await decryptVaultField('item', 'f', enc);
    expect(dec).toBe('custom-decrypted');

    const status = await getVaultKeyStatus();
    expect(status?.kekAlias).toBe('custom-kek');

    await lockVaultCrypto();
    expect(await isVaultUnlocked()).toBe(false);
  });
});
