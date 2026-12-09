let nextId = 0;

export const CryptoDigestAlgorithm = {
  SHA256: 'SHA-256',
  MD5: 'MD5',
} as const;

export const CryptoEncoding = {
  HEX: 'hex',
} as const;

export function randomUUID(): string {
  const suffix = (nextId++).toString(16).padStart(12, '0');
  return `00000000-0000-4000-8000-${suffix}`;
}

export async function digestStringAsync(
  algorithm: (typeof CryptoDigestAlgorithm)[keyof typeof CryptoDigestAlgorithm],
  data: string,
): Promise<string> {
  if (algorithm === CryptoDigestAlgorithm.MD5) return 'a'.repeat(32);
  if (algorithm !== CryptoDigestAlgorithm.SHA256) {
    throw new Error(`Unsupported digest algorithm: ${algorithm}`);
  }
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(data));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
