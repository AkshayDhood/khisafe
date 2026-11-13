import { beforeEach, describe, expect, it } from '@jest/globals';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import type { DbClient } from '../src/core/database/connection/adapter';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import {
  createCustomSmsRule,
  deleteCustomSmsRule,
  getCustomSmsRule,
  listCustomSmsRules,
  toggleCustomSmsRule,
  updateCustomSmsRule,
} from '../src/core/database/repositories/smsRules';
import { listCategories } from '../src/core/database/repositories/categories';
import {
  getCustomSmsRulesEnabled,
  setCustomSmsRulesEnabled,
} from '../src/core/database/repositories/settings';

describe('custom SMS rule storage', () => {
  let db: DbClient;
  let categoryId: string;

  beforeEach(async () => {
    db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    categoryId = (await listCategories(db))[0]!.id;
  });

  it('creates enabled rules by default and persists their fields', async () => {
    const rule = await createCustomSmsRule(db, {
      name: 'Food Delivery',
      keyword: 'Zomato',
      matchType: 'contains',
      categoryId,
      transactionType: 'expense',
      priority: 100,
    });

    expect(await getCustomSmsRule(db, rule.id)).toMatchObject({
      name: 'Food Delivery',
      keyword: 'Zomato',
      categoryId,
      isEnabled: true,
    });
  });

  it('lists rules by priority and persists enabled state', async () => {
    const lower = await createCustomSmsRule(db, {
      name: 'Lower',
      keyword: 'shop',
      matchType: 'contains',
      categoryId,
      transactionType: 'any',
      priority: 10,
    });
    const higher = await createCustomSmsRule(db, {
      name: 'Higher',
      keyword: 'market',
      matchType: 'contains',
      categoryId,
      transactionType: 'any',
      priority: 50,
    });
    await toggleCustomSmsRule(db, lower.id, false);

    expect(await listCustomSmsRules(db)).toMatchObject([
      { id: higher.id, isEnabled: true },
      { id: lower.id, isEnabled: false },
    ]);
    await toggleCustomSmsRule(db, lower.id, true);
    expect(await getCustomSmsRule(db, lower.id)).toMatchObject({ isEnabled: true });
  });

  it('updates and deletes rules', async () => {
    const rule = await createCustomSmsRule(db, {
      name: 'Original',
      keyword: 'shop',
      matchType: 'contains',
      categoryId,
      transactionType: 'expense',
      priority: 10,
    });
    await updateCustomSmsRule(db, rule.id, { name: 'Updated', priority: 25 });

    expect(await getCustomSmsRule(db, rule.id)).toMatchObject({
      name: 'Updated',
      priority: 25,
    });

    await deleteCustomSmsRule(db, rule.id);
    expect(await getCustomSmsRule(db, rule.id)).toBeNull();
  });

  it('accepts a 25-character keyword and rejects longer keywords on create and update', async () => {
    const input = {
      name: 'Keyword limit',
      keyword: 'x'.repeat(25),
      matchType: 'contains' as const,
      categoryId,
      transactionType: 'any' as const,
      priority: 10,
    };
    const rule = await createCustomSmsRule(db, input);
    expect((await getCustomSmsRule(db, rule.id))?.keyword).toBe(input.keyword);
    await expect(createCustomSmsRule(db, { ...input, keyword: 'x'.repeat(26) })).rejects.toThrow(
      'Keyword must be 25 characters or fewer',
    );
    await expect(updateCustomSmsRule(db, rule.id, { keyword: 'x'.repeat(26) })).rejects.toThrow(
      'Keyword must be 25 characters or fewer',
    );
    expect((await getCustomSmsRule(db, rule.id))?.keyword).toBe(input.keyword);
  });

  it('requires an existing overlong keyword to be shortened before updating a rule', async () => {
    const rule = await createCustomSmsRule(db, {
      name: 'Existing rule',
      keyword: 'merchant',
      matchType: 'contains',
      categoryId,
      transactionType: 'any',
      priority: 10,
    });
    await db.run('UPDATE custom_sms_rules SET keyword = ? WHERE id = ?', ['x'.repeat(26), rule.id]);
    await expect(updateCustomSmsRule(db, rule.id, { name: 'Updated' })).rejects.toThrow(
      'Keyword must be 25 characters or fewer',
    );
    await updateCustomSmsRule(db, rule.id, { keyword: 'x'.repeat(25) });
    expect((await getCustomSmsRule(db, rule.id))?.keyword).toBe('x'.repeat(25));
  });

  it('preserves rules when migrations are rerun', async () => {
    const rule = await createCustomSmsRule(db, {
      name: 'Persistent',
      keyword: 'merchant',
      matchType: 'contains',
      categoryId,
      transactionType: 'any',
      priority: 40,
    });

    await migrate(db);

    expect(await getCustomSmsRule(db, rule.id)).toMatchObject({
      id: rule.id,
      keyword: 'merchant',
    });
  });

  it('persists the master toggle', async () => {
    expect(await getCustomSmsRulesEnabled(db)).toBe(false);
    await setCustomSmsRulesEnabled(db, true);
    expect(await getCustomSmsRulesEnabled(db)).toBe(true);
    await setCustomSmsRulesEnabled(db, false);
    expect(await getCustomSmsRulesEnabled(db)).toBe(false);
  });
});
