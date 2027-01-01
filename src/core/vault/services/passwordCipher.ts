import { NativeModules, Platform } from 'react-native';

type NativePasswordCipherModule = {
  encryptPassword: (plaintext: string) => Promise<string>;
  decryptPassword: (encryptedValue: string) => Promise<string>;
};

const ENVELOPE_PREFIX = 'v1:';

function getNativeModule(): NativePasswordCipherModule {
  if (Platform.OS !== 'android') {
    throw new Error('Password encryption is only available on Android.');
  }
  const mod = NativeModules.KhisafeAuthModule as Partial<NativePasswordCipherModule> | undefined;
  if (
    !mod ||
    typeof mod.encryptPassword !== 'function' ||
    typeof mod.decryptPassword !== 'function'
  ) {
    throw new Error('Password encryption module is unavailable.');
  }
  return mod as NativePasswordCipherModule;
}

export function isEncryptedPasswordEnvelope(value: string): boolean {
  if (!value.startsWith(ENVELOPE_PREFIX)) return false;
  const parts = value.split(':');
  return parts.length === 4 && parts[0] === 'v1' && parts[1]!.length > 0 && parts[2]!.length > 0;
}

export async function encryptPassword(plaintext: string): Promise<string> {
  return getNativeModule().encryptPassword(plaintext);
}

export async function decryptPassword(encryptedValue: string): Promise<string> {
  if (!isEncryptedPasswordEnvelope(encryptedValue)) {
    throw new Error('Stored password format is invalid.');
  }
  return getNativeModule().decryptPassword(encryptedValue);
}
