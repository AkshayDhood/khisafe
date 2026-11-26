import { NativeModules, Platform } from 'react-native';
import type { EncryptedPayload, VaultKeyMetadata, VaultKeyStatusInfo } from '../types';

type NativeKhisafeAuthModule = {
  isVaultUnlocked: () => Promise<boolean>;
  generateVaultKey: (version: number) => Promise<VaultKeyMetadata>;
  unlockVault: (
    wrappedDek: string,
    wrappingIv: string,
    wrappingTag: string,
    version: number,
  ) => Promise<boolean>;
  lockVault: () => Promise<void>;
  encryptVaultPayload: (
    itemId: string,
    fieldKey: string,
    plaintext: string,
  ) => Promise<EncryptedPayload>;
  decryptVaultPayload: (
    itemId: string,
    fieldKey: string,
    keyVersion: number,
    ciphertext: string,
    iv: string,
    authTag: string,
  ) => Promise<string>;
  getVaultKeyStatus: () => Promise<VaultKeyStatusInfo>;
  deleteVaultKekAlias?: () => Promise<boolean>;
};

function getNativeAuthModule(): NativeKhisafeAuthModule | null {
  if (Platform.OS !== 'android') return null;
  const module = NativeModules.KhisafeAuthModule as Partial<NativeKhisafeAuthModule> | undefined;
  if (
    !module ||
    typeof module.isVaultUnlocked !== 'function' ||
    typeof module.generateVaultKey !== 'function' ||
    typeof module.unlockVault !== 'function' ||
    typeof module.lockVault !== 'function' ||
    typeof module.encryptVaultPayload !== 'function' ||
    typeof module.decryptVaultPayload !== 'function'
  ) {
    return null;
  }
  return module as NativeKhisafeAuthModule;
}

export function isNativeVaultAvailable(): boolean {
  return getNativeAuthModule() !== null;
}

export async function nativeIsVaultUnlocked(): Promise<boolean> {
  const module = getNativeAuthModule();
  if (!module) return false;
  return module.isVaultUnlocked();
}

export async function nativeGenerateVaultKey(version = 1): Promise<VaultKeyMetadata> {
  const module = getNativeAuthModule();
  if (!module) throw new Error('Native KhisafeAuthModule is unavailable');
  const result = await module.generateVaultKey(version);
  return {
    ...result,
    createdAt: result.createdAt || new Date().toISOString(),
  };
}

export async function nativeUnlockVault(metadata: VaultKeyMetadata): Promise<boolean> {
  const module = getNativeAuthModule();
  if (!module) throw new Error('Native KhisafeAuthModule is unavailable');
  return module.unlockVault(
    metadata.wrappedDek,
    metadata.wrappingIv,
    metadata.wrappingTag,
    metadata.version,
  );
}

export async function nativeLockVault(): Promise<void> {
  const module = getNativeAuthModule();
  if (!module) return;
  await module.lockVault();
}

export async function nativeEncryptVaultPayload(
  itemId: string,
  fieldKey: string,
  plaintext: string,
): Promise<EncryptedPayload> {
  const module = getNativeAuthModule();
  if (!module) throw new Error('Native KhisafeAuthModule is unavailable');
  return module.encryptVaultPayload(itemId, fieldKey, plaintext);
}

export async function nativeDecryptVaultPayload(
  itemId: string,
  fieldKey: string,
  payload: EncryptedPayload,
): Promise<string> {
  const module = getNativeAuthModule();
  if (!module) throw new Error('Native KhisafeAuthModule is unavailable');
  return module.decryptVaultPayload(
    itemId,
    fieldKey,
    payload.keyVersion,
    payload.ciphertext,
    payload.iv,
    payload.authTag,
  );
}

export async function nativeGetVaultKeyStatus(): Promise<VaultKeyStatusInfo | null> {
  const module = getNativeAuthModule();
  if (!module || typeof module.getVaultKeyStatus !== 'function') return null;
  return module.getVaultKeyStatus();
}

export async function nativeDeleteVaultKekAlias(): Promise<boolean> {
  const module = getNativeAuthModule();
  if (!module || typeof module.deleteVaultKekAlias !== 'function') {
    throw new Error('Native KhisafeAuthModule deleteVaultKekAlias is unavailable');
  }
  return module.deleteVaultKekAlias();
}
