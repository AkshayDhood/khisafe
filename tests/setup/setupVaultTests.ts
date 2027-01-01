/* eslint-disable @typescript-eslint/no-require-imports */
import { NativeModules, Platform } from 'react-native';

declare const Buffer: {
  from(data: string | Uint8Array, encoding?: string): any;
  concat(list: any[]): any;
};

const PASSWORD_ENVELOPE_PREFIX = 'v1';
const PASSWORD_IV_BYTES = 12;
const PASSWORD_TAG_BYTES = 16;
// Test-only static 256-bit key for Node crypto AES-256-GCM simulation in Jest.
const TEST_KEY_HEX = '4b68697361666550617373776f72644b657956312d41455332353647434d2123';

function getTestCrypto() {
  return require('crypto') as {
    randomBytes(size: number): any;
    createCipheriv(alg: string, key: any, iv: any): any;
    createDecipheriv(alg: string, key: any, iv: any): any;
  };
}

export function mockEncryptPassword(plaintext: string): Promise<string> {
  const crypto = getTestCrypto();
  const key = Buffer.from(TEST_KEY_HEX, 'hex');
  const iv = crypto.randomBytes(PASSWORD_IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(Buffer.from(plaintext, 'utf8')),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return Promise.resolve(
    [
      PASSWORD_ENVELOPE_PREFIX,
      iv.toString('base64'),
      tag.toString('base64'),
      ciphertext.toString('base64'),
    ].join(':'),
  );
}

export function mockDecryptPassword(encryptedValue: string): Promise<string> {
  const parts = encryptedValue.split(':');
  if (parts.length !== 4 || parts[0] !== PASSWORD_ENVELOPE_PREFIX) {
    return Promise.reject(new Error('Stored password format is invalid.'));
  }
  const iv = Buffer.from(parts[1]!, 'base64');
  const tag = Buffer.from(parts[2]!, 'base64');
  const ciphertext = Buffer.from(parts[3]!, 'base64');
  if (iv.length !== PASSWORD_IV_BYTES || tag.length !== PASSWORD_TAG_BYTES) {
    return Promise.reject(new Error('Stored password parameters are invalid.'));
  }
  try {
    const crypto = getTestCrypto();
    const key = Buffer.from(TEST_KEY_HEX, 'hex');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return Promise.resolve(decrypted.toString('utf8'));
  } catch {
    return Promise.reject(new Error('Stored password could not be verified.'));
  }
}

(NativeModules as Record<string, unknown>).KhisafeAuthModule = {
  encryptPassword: mockEncryptPassword,
  decryptPassword: mockDecryptPassword,
};
