import { describe, expect, it } from '@jest/globals';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import { migrate } from '../src/core/database/initialization/migrate';

describe('Vault database schema & constraints', () => {
  it('enforces allowed item types in vault_items', async () => {
    const db = await createSqlJsClient();
    await migrate(db);

    // Valid item types: NOTE, PASSWORD, BIRTHDAY
    await db.run(
      `INSERT INTO vault_items (id, type, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
      ['v1', 'NOTE', 'Secret Note', '2026-01-01', '2026-01-01'],
    );
    await db.run(
      `INSERT INTO vault_items (id, type, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
      ['v2', 'PASSWORD', 'Gmail Password', '2026-01-01', '2026-01-01'],
    );
    await db.run(
      `INSERT INTO vault_items (id, type, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
      ['v3', 'BIRTHDAY', 'Alice Birthday', '2026-01-01', '2026-01-01'],
    );

    const items = await db.all<{ id: string; type: string }>(
      'SELECT id, type FROM vault_items ORDER BY id',
    );
    expect(items).toEqual([
      { id: 'v1', type: 'NOTE' },
      { id: 'v2', type: 'PASSWORD' },
      { id: 'v3', type: 'BIRTHDAY' },
    ]);

    // Invalid item type should violate CHECK constraint
    await expect(
      db.run(
        `INSERT INTO vault_items (id, type, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
        ['v4', 'INVALID_TYPE', 'Bad Item', '2026-01-01', '2026-01-01'],
      ),
    ).rejects.toThrow();
  });

  it('enforces foreign key cascading for vault_item_data', async () => {
    const db = await createSqlJsClient();
    await migrate(db);

    await db.run(
      `INSERT INTO vault_items (id, type, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
      ['item-1', 'PASSWORD', 'Login', '2026-01-01', '2026-01-01'],
    );

    await db.run(
      `INSERT INTO vault_item_data (id, item_id, field_key, ciphertext, iv, auth_tag, key_version, algorithm, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        'data-1',
        'item-1',
        'password',
        'enc_data',
        'iv_1',
        'tag_1',
        1,
        'AES-256-GCM',
        '2026-01-01',
        '2026-01-01',
      ],
    );

    const dataBefore = await db.get('SELECT * FROM vault_item_data WHERE item_id = ?', ['item-1']);
    expect(dataBefore).toBeDefined();

    // Deleting vault_item cascades and deletes associated vault_item_data
    await db.run('DELETE FROM vault_items WHERE id = ?', ['item-1']);
    const dataAfter = await db.get('SELECT * FROM vault_item_data WHERE item_id = ?', ['item-1']);
    expect(dataAfter).toBeUndefined();
  });

  it('sets category_id to NULL when referenced category is deleted', async () => {
    const db = await createSqlJsClient();
    await migrate(db);

    await db.run(
      `INSERT INTO vault_categories (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)`,
      ['cat-1', 'Banking', '2026-01-01', '2026-01-01'],
    );

    await db.run(
      `INSERT INTO vault_items (id, type, title, category_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
      ['item-1', 'PASSWORD', 'Bank Login', 'cat-1', '2026-01-01', '2026-01-01'],
    );

    await db.run('DELETE FROM vault_categories WHERE id = ?', ['cat-1']);
    const item = await db.get<{ category_id: string | null }>(
      'SELECT category_id FROM vault_items WHERE id = ?',
      ['item-1'],
    );
    expect(item?.category_id).toBeNull();
  });

  it('enforces UNIQUE(item_id, field_key) constraint on vault_item_data', async () => {
    const db = await createSqlJsClient();
    await migrate(db);

    await db.run(
      `INSERT INTO vault_items (id, type, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
      ['item-1', 'PASSWORD', 'Email', '2026-01-01', '2026-01-01'],
    );

    await db.run(
      `INSERT INTO vault_item_data (id, item_id, field_key, ciphertext, iv, auth_tag, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ['d1', 'item-1', 'password', 'enc_1', 'iv_1', 'tag_1', '2026-01-01', '2026-01-01'],
    );

    // Duplicate field_key for same item must fail
    await expect(
      db.run(
        `INSERT INTO vault_item_data (id, item_id, field_key, ciphertext, iv, auth_tag, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ['d2', 'item-1', 'password', 'enc_2', 'iv_2', 'tag_2', '2026-01-01', '2026-01-01'],
      ),
    ).rejects.toThrow();
  });

  it('enforces key status CHECK constraint in vault_key_metadata', async () => {
    const db = await createSqlJsClient();
    await migrate(db);

    await db.run(
      `INSERT INTO vault_key_metadata (version, wrapped_dek, wrapping_iv, wrapping_tag, created_at, status)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [1, 'wrapped_1', 'iv_1', 'tag_1', '2026-01-01', 'active'],
    );

    await db.run(
      `INSERT INTO vault_key_metadata (version, wrapped_dek, wrapping_iv, wrapping_tag, created_at, status)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [2, 'wrapped_2', 'iv_2', 'tag_2', '2026-01-01', 'rotated'],
    );

    // Invalid status should fail
    await expect(
      db.run(
        `INSERT INTO vault_key_metadata (version, wrapped_dek, wrapping_iv, wrapping_tag, created_at, status)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [3, 'wrapped_3', 'iv_3', 'tag_3', '2026-01-01', 'invalid_status'],
      ),
    ).rejects.toThrow();
  });

  it('keeps vault_settings isolated from finance app_settings', async () => {
    const db = await createSqlJsClient();
    await migrate(db);

    await db.run(`INSERT INTO app_settings (key, value) VALUES ('currency', 'INR')`);
    await db.run(
      `INSERT INTO vault_settings (key, value, created_at, updated_at) VALUES ('auto_lock_minutes', '5', '2026-01-01', '2026-01-01')`,
    );

    const appSetting = await db.get('SELECT * FROM app_settings WHERE key = ?', [
      'auto_lock_minutes',
    ]);
    expect(appSetting).toBeUndefined();

    const vaultSetting = await db.get<{ value: string }>(
      'SELECT value FROM vault_settings WHERE key = ?',
      ['auto_lock_minutes'],
    );
    expect(vaultSetting?.value).toBe('5');
  });
});
