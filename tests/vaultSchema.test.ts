import { describe, expect, it } from '@jest/globals';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import { migrate } from '../src/core/database/initialization/migrate';

describe('Vault database schema & constraints', () => {
  it('enforces allowed item types in vault_items', async () => {
    const db = await createSqlJsClient();
    await migrate(db);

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
      `INSERT INTO vault_item_data (id, item_id, field_key, value, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      ['data-1', 'item-1', 'password', 'v1:iv:tag:ct', '2026-01-01', '2026-01-01'],
    );

    const dataBefore = await db.get('SELECT * FROM vault_item_data WHERE item_id = ?', ['item-1']);
    expect(dataBefore).toBeDefined();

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
      `INSERT INTO vault_item_data (id, item_id, field_key, value, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      ['d1', 'item-1', 'password', 'v1:iv:tag:ct1', '2026-01-01', '2026-01-01'],
    );

    await expect(
      db.run(
        `INSERT INTO vault_item_data (id, item_id, field_key, value, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        ['d2', 'item-1', 'password', 'v1:iv:tag:ct2', '2026-01-01', '2026-01-01'],
      ),
    ).rejects.toThrow();
  });

  it('does not create obsolete vault_key_metadata table', async () => {
    const db = await createSqlJsClient();
    await migrate(db);

    const row = await db.get<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='vault_key_metadata'",
    );
    expect(row).toBeUndefined();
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
