import type { EncryptedPayload, VaultKeyMetadata, VaultKeyStatusInfo } from '../types';
import {
  isNativeVaultAvailable,
  nativeDecryptVaultPayload,
  nativeDeleteVaultKekAlias,
  nativeEncryptVaultPayload,
  nativeGenerateVaultKey,
  nativeGetVaultKeyStatus,
  nativeIsVaultUnlocked,
  nativeLockVault,
  nativeUnlockVault,
} from './nativeVaultBridge';

/**
 * Driver interface for Vault cryptographic operations.
 *
 * Security Requirements:
 * - Production Android MUST use the native Android Keystore-backed implementation.
 * - If the native module is unavailable on Android, fails closed immediately.
 * - Never silently falls back to JavaScript/software encryption in production.
 * - Software cipher is ONLY permitted in unit testing environments via setVaultCipherDriver().
 */
export interface VaultCipherDriver {
  isVaultUnlocked: () => Promise<boolean>;
  generateVaultKeyMetadata: (version?: number) => Promise<VaultKeyMetadata>;
  unlockVaultCrypto: (metadata: VaultKeyMetadata) => Promise<boolean>;
  lockVaultCrypto: () => Promise<void>;
  encryptVaultField: (
    itemId: string,
    fieldKey: string,
    plaintext: string,
  ) => Promise<EncryptedPayload>;
  decryptVaultField: (
    itemId: string,
    fieldKey: string,
    payload: EncryptedPayload,
  ) => Promise<string>;
  getVaultKeyStatus: () => Promise<VaultKeyStatusInfo | null>;
  deleteVaultKekAlias?: () => Promise<boolean>;
}

function assertNativeVaultAvailable(): void {
  if (!isNativeVaultAvailable()) {
    throw new Error(
      'Native Android Keystore Vault encryption module (KhisafeAuthModule) is unavailable. ' +
        'Software encryption fallback is strictly prohibited on Android. Failing closed.',
    );
  }
}

const defaultNativeDriver: VaultCipherDriver = {
  isVaultUnlocked: async () => {
    assertNativeVaultAvailable();
    return nativeIsVaultUnlocked();
  },
  generateVaultKeyMetadata: async (version = 1) => {
    assertNativeVaultAvailable();
    return nativeGenerateVaultKey(version);
  },
  unlockVaultCrypto: async (metadata) => {
    assertNativeVaultAvailable();
    return nativeUnlockVault(metadata);
  },
  lockVaultCrypto: async () => {
    if (isNativeVaultAvailable()) {
      await nativeLockVault();
    }
  },
  encryptVaultField: async (itemId, fieldKey, plaintext) => {
    assertNativeVaultAvailable();
    return nativeEncryptVaultPayload(itemId, fieldKey, plaintext);
  },
  decryptVaultField: async (itemId, fieldKey, payload) => {
    assertNativeVaultAvailable();
    return nativeDecryptVaultPayload(itemId, fieldKey, payload);
  },
  getVaultKeyStatus: async () => {
    assertNativeVaultAvailable();
    return nativeGetVaultKeyStatus();
  },
  deleteVaultKekAlias: async () => {
    assertNativeVaultAvailable();
    return nativeDeleteVaultKekAlias();
  },
};

let activeDriver: VaultCipherDriver = defaultNativeDriver;

export function setVaultCipherDriver(driver: VaultCipherDriver): void {
  activeDriver = driver;
}

export function resetVaultCipherDriver(): void {
  activeDriver = defaultNativeDriver;
}

export async function isVaultUnlocked(): Promise<boolean> {
  return activeDriver.isVaultUnlocked();
}

export async function generateVaultKeyMetadata(version = 1): Promise<VaultKeyMetadata> {
  return activeDriver.generateVaultKeyMetadata(version);
}

export async function unlockVaultCrypto(metadata: VaultKeyMetadata): Promise<boolean> {
  return activeDriver.unlockVaultCrypto(metadata);
}

export async function lockVaultCrypto(): Promise<void> {
  return activeDriver.lockVaultCrypto();
}

export async function encryptVaultField(
  itemId: string,
  fieldKey: string,
  plaintext: string,
): Promise<EncryptedPayload> {
  return activeDriver.encryptVaultField(itemId, fieldKey, plaintext);
}

export async function decryptVaultField(
  itemId: string,
  fieldKey: string,
  payload: EncryptedPayload,
): Promise<string> {
  return activeDriver.decryptVaultField(itemId, fieldKey, payload);
}

export async function getVaultKeyStatus(): Promise<VaultKeyStatusInfo | null> {
  return activeDriver.getVaultKeyStatus();
}

export async function deleteVaultKekAlias(): Promise<boolean> {
  if (!activeDriver.deleteVaultKekAlias) {
    return false;
  }
  return activeDriver.deleteVaultKekAlias();
}
