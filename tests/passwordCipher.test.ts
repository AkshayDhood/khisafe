import { describe, expect, it, beforeAll, afterAll } from '@jest/globals';
import { Platform } from 'react-native';
import {
  decryptPassword,
  encryptPassword,
  isEncryptedPasswordEnvelope,
} from '../src/core/vault/services/passwordCipher';
import {
  getEncryptedVaultPassword,
  getVaultItemWithFields,
  saveVaultItemWithFields,
} from '../src/core/vault/services/vaultService';
import { getVaultItemData } from '../src/core/vault/repositories/vaultItemDataRepository';
import type { DbClient } from '../src/core/database/connection/adapter';

function createInMemoryVaultDb(): {
  db: DbClient;
  items: Map<string, Record<string, unknown>>;
  data: Map<string, Record<string, unknown>>;
} {
  const items = new Map<string, Record<string, unknown>>();
  const data = new Map<string, Record<string, unknown>>();

  const db = {
    withExclusiveTransaction: async <T>(fn: (tx: DbClient) => Promise<T>) => fn(db),
    withTransaction: async <T>(fn: (tx: DbClient) => Promise<T>) => fn(db),
    run: async (sql: string, params: unknown[] = []) => {
      if (sql.includes('INSERT INTO vault_items')) {
        const [
          id,
          type,
          title,
          category_id,
          is_archived,
          is_deleted,
          deleted_at,
          created_at,
          updated_at,
        ] = params;
        items.set(String(id), {
          id,
          type,
          title,
          category_id,
          is_archived,
          is_deleted,
          deleted_at,
          created_at,
          updated_at,
        });
      } else if (sql.includes('UPDATE vault_items')) {
        const [type, title, category_id, is_archived, is_deleted, deleted_at, updated_at, id] =
          params;
        const existing = items.get(String(id));
        if (existing) {
          items.set(String(id), {
            ...existing,
            type,
            title,
            category_id,
            is_archived,
            is_deleted,
            deleted_at,
            updated_at,
          });
        }
      } else if (sql.includes('INSERT INTO vault_item_data')) {
        const [id, item_id, field_key, value, created_at, updated_at] = params;
        data.set(`${item_id}:${field_key}`, {
          id,
          item_id,
          field_key,
          value,
          created_at,
          updated_at,
        });
      } else if (sql.includes('DELETE FROM vault_item_data WHERE item_id = ?')) {
        const itemId = String(params[0]);
        for (const k of [...data.keys()]) {
          if (k.startsWith(`${itemId}:`)) data.delete(k);
        }
      }
    },
    get: async <T>(sql: string, params: unknown[] = []): Promise<T | undefined> => {
      if (sql.includes('FROM vault_items WHERE id = ?')) {
        return items.get(String(params[0])) as T | undefined;
      }
      if (sql.includes('FROM vault_item_data WHERE item_id = ? AND field_key = ?')) {
        return data.get(`${params[0]}:${params[1]}`) as T | undefined;
      }
      return undefined;
    },
    all: async <T>(sql: string, params: unknown[] = []): Promise<T[]> => {
      if (sql.includes('FROM vault_item_data WHERE item_id = ?')) {
        const itemId = String(params[0]);
        return [...data.entries()]
          .filter(([k]) => k.startsWith(`${itemId}:`))
          .map(([, v]) => v as T);
      }
      return [];
    },
  } as unknown as DbClient;

  return { db, items, data };
}

describe('Password-only AES-256-GCM encryption', () => {
  const originalOs = Platform.OS;

  beforeAll(() => {
    Platform.OS = 'android';
  });

  afterAll(() => {
    Platform.OS = originalOs;
  });

  it('encrypts plaintext into a versioned v1 envelope with a fresh random IV per call', async () => {
    const first = await encryptPassword('my-secret-password');
    const second = await encryptPassword('my-secret-password');

    expect(isEncryptedPasswordEnvelope(first)).toBe(true);
    expect(isEncryptedPasswordEnvelope(second)).toBe(true);
    expect(first).not.toBe(second);
    expect(first.split(':')).toHaveLength(4);
    expect(first).not.toContain('my-secret-password');

    expect(await decryptPassword(first)).toBe('my-secret-password');
    expect(await decryptPassword(second)).toBe('my-secret-password');
  });

  it('always encrypts plaintext even if it resembles an encrypted envelope', async () => {
    const lookalike = 'v1:fakeIv:fakeTag:fakeCiphertext';
    const encrypted = await encryptPassword(lookalike);

    expect(encrypted).not.toBe(lookalike);
    expect(isEncryptedPasswordEnvelope(encrypted)).toBe(true);
    expect(await decryptPassword(encrypted)).toBe(lookalike);
  });

  it('rejects malformed envelopes and tampered ciphertext/tags', async () => {
    await expect(decryptPassword('plaintext')).rejects.toThrow(/format is invalid/i);
    await expect(decryptPassword('v2:abc:def:ghi')).rejects.toThrow(/format is invalid/i);
    await expect(decryptPassword('v1:short:short:data')).rejects.toThrow(/parameters are invalid/i);

    const valid = await encryptPassword('super-secret');
    const parts = valid.split(':');
    const tampered = `${parts[0]}:${parts[1]}:${parts[2]}:AAAA`;
    await expect(decryptPassword(tampered)).rejects.toThrow(/could not be verified/i);
  });

  it('encrypts only PASSWORD/password before DB write and omits it from general reads', async () => {
    const { db } = createInMemoryVaultDb();
    const saved = await saveVaultItemWithFields(
      db,
      { type: 'PASSWORD', title: 'GitHub' },
      { username: 'me@example.com', password: 'ghp_secret_value', notes: '2FA enabled' },
    );

    const storedPassword = await getVaultItemData(db, saved.id, 'password');
    const storedUsername = await getVaultItemData(db, saved.id, 'username');
    expect(storedPassword?.value).toBeDefined();
    expect(isEncryptedPasswordEnvelope(storedPassword!.value)).toBe(true);
    expect(storedPassword!.value).not.toContain('ghp_secret_value');
    expect(storedUsername?.value).toBe('me@example.com');

    const loaded = await getVaultItemWithFields(db, saved.id);
    expect(loaded?.fields.username).toBe('me@example.com');
    expect(loaded?.fields.notes).toBe('2FA enabled');
    expect(loaded?.fields.password).toBeUndefined();

    const encrypted = await getEncryptedVaultPassword(db, saved.id);
    expect(encrypted).toBe(storedPassword!.value);
    expect(await decryptPassword(encrypted!)).toBe('ghp_secret_value');
  });

  it('preserves existing password ciphertext when updating metadata with empty/omitted password', async () => {
    const { db } = createInMemoryVaultDb();
    const created = await saveVaultItemWithFields(
      db,
      { type: 'PASSWORD', title: 'Bank' },
      { username: 'user1', password: 'initial-password' },
    );
    const originalCipher = await getEncryptedVaultPassword(db, created.id);

    await saveVaultItemWithFields(
      db,
      { id: created.id, type: 'PASSWORD', title: 'Bank Updated' },
      { username: 'user2', password: '' },
    );
    expect(await getEncryptedVaultPassword(db, created.id)).toBe(originalCipher);

    await saveVaultItemWithFields(
      db,
      { id: created.id, type: 'PASSWORD', title: 'Bank Updated 2' },
      { username: 'user3', password: 'rotated-password' },
    );
    const rotatedCipher = await getEncryptedVaultPassword(db, created.id);
    expect(rotatedCipher).not.toBe(originalCipher);
    expect(await decryptPassword(rotatedCipher!)).toBe('rotated-password');
  });

  it('stores NOTE items as ordinary unencrypted values', async () => {
    const { db } = createInMemoryVaultDb();
    const note = await saveVaultItemWithFields(
      db,
      { type: 'NOTE', title: 'Shopping List' },
      { content: 'Milk, eggs', password: 'not-a-password-item' },
    );
    const storedContent = await getVaultItemData(db, note.id, 'content');
    const storedExtra = await getVaultItemData(db, note.id, 'password');
    expect(storedContent?.value).toBe('Milk, eggs');
    expect(storedExtra?.value).toBe('not-a-password-item');
  });
});
