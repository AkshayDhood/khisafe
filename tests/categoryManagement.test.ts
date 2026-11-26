import { beforeEach, describe, expect, it } from '@jest/globals';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import type { DbClient } from '../src/core/database/connection/adapter';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import {
  createCategory,
  createCustomSmsRule,
  createTransaction,
  deleteCategory,
  isProtectedDefaultCategory,
  listAccounts,
  listCategories,
  listCustomSmsRules,
  listTransactions,
} from '../src/core/database/repositories';
import { categoryColorSwatchStyle } from '../src/features/transactions/utils/categoryColorPresentation';
import { CATEGORY_COLORS } from '../src/shared/utils/icons';
import { toLocalDateString } from '../src/shared/utils/dates';

describe('category management', () => {
  let db: DbClient;

  beforeEach(async () => {
    db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
  });

  it('uses each selected category color as the visible swatch fill', () => {
    const [first, second] = CATEGORY_COLORS;
    expect(categoryColorSwatchStyle(first, false, '#FFFFFF', '#CCCCCC')).toEqual({
      backgroundColor: first,
      borderColor: '#CCCCCC',
    });
    expect(categoryColorSwatchStyle(second, true, '#123456', '#CCCCCC')).toEqual({
      backgroundColor: second,
      borderColor: '#123456',
    });
    expect(first).not.toBe(second);
  });

  it('prevents deleting the default Other category', async () => {
    const other = (await listCategories(db, 'expense')).find(
      (category) => category.name === 'Other',
    )!;
    expect(isProtectedDefaultCategory(other)).toBe(true);
    await expect(deleteCategory(db, other.id)).rejects.toThrow('default Other category');
    expect((await listCategories(db, 'expense')).some((category) => category.id === other.id)).toBe(
      true,
    );
  });

  it('reassigns transactions to Other before deleting a category', async () => {
    const category = await createCategory(db, {
      name: 'Temporary category',
      kind: 'expense',
      icon: 'other',
      color: CATEGORY_COLORS[0],
    });
    const other = (await listCategories(db, 'expense')).find((item) => item.name === 'Other')!;
    const account = (await listAccounts(db)).find((item) => item.type === 'cash')!;
    for (const amountPaise of [1000, 2000]) {
      await createTransaction(db, {
        type: 'expense',
        amountPaise,
        categoryId: category.id,
        accountId: account.id,
        counterpartyAccountId: null,
        paymentMethod: 'cash',
        localDate: toLocalDateString(),
        note: null,
        merchant: null,
      });
    }

    await deleteCategory(db, category.id);

    expect((await listCategories(db)).some((item) => item.id === category.id)).toBe(false);
    expect(await listTransactions(db)).toMatchObject([
      { categoryId: other.id },
      { categoryId: other.id },
    ]);
  });

  it('rolls back transaction reassignment if category deletion fails', async () => {
    const category = await createCategory(db, {
      name: 'Protected by trigger',
      kind: 'expense',
      icon: 'other',
      color: CATEGORY_COLORS[0],
    });
    const account = (await listAccounts(db)).find((item) => item.type === 'cash')!;
    await createTransaction(db, {
      type: 'expense',
      amountPaise: 1000,
      categoryId: category.id,
      accountId: account.id,
      counterpartyAccountId: null,
      paymentMethod: 'cash',
      localDate: toLocalDateString(),
      note: null,
      merchant: null,
    });
    await db.exec(
      `CREATE TRIGGER reject_category_delete BEFORE DELETE ON categories
       WHEN OLD.id = '${category.id}'
       BEGIN SELECT RAISE(ABORT, 'delete rejected'); END`,
    );

    await expect(deleteCategory(db, category.id)).rejects.toThrow('delete rejected');

    expect((await listCategories(db)).some((item) => item.id === category.id)).toBe(true);
    expect(await listTransactions(db)).toMatchObject([{ categoryId: category.id }]);
  });

  it('reassigns custom SMS rules to Other before deleting a category', async () => {
    const category = await createCategory(db, {
      name: 'Coffee Rule Category',
      kind: 'expense',
      icon: 'other',
      color: CATEGORY_COLORS[0],
    });
    const other = (await listCategories(db, 'expense')).find((item) => item.name === 'Other')!;
    const rule = await createCustomSmsRule(db, {
      name: 'Coffee Rule',
      keyword: 'coffee',
      matchType: 'contains',
      categoryId: category.id,
      transactionType: 'expense',
      priority: 10,
      isEnabled: true,
    });
    const unrelatedCategory = (await listCategories(db, 'expense')).find(
      (item) => item.id !== category.id && item.id !== other.id,
    )!;
    const unrelatedRule = await createCustomSmsRule(db, {
      name: 'Groceries Rule',
      keyword: 'groceries',
      matchType: 'contains',
      categoryId: unrelatedCategory.id,
      transactionType: 'expense',
      priority: 5,
      isEnabled: true,
    });

    await deleteCategory(db, category.id);

    expect((await listCategories(db)).some((item) => item.id === category.id)).toBe(false);
    const rulesAfter = await listCustomSmsRules(db);
    expect(rulesAfter.find((item) => item.id === rule.id)?.categoryId).toBe(other.id);
    expect(rulesAfter.find((item) => item.id === unrelatedRule.id)?.categoryId).toBe(
      unrelatedCategory.id,
    );
  });

  it('rolls back custom SMS rule reassignment when category deletion fails', async () => {
    const category = await createCategory(db, {
      name: 'Rule Rollback Category',
      kind: 'expense',
      icon: 'other',
      color: CATEGORY_COLORS[0],
    });
    const rule = await createCustomSmsRule(db, {
      name: 'Cab Rule',
      keyword: 'cab',
      matchType: 'contains',
      categoryId: category.id,
      transactionType: 'expense',
      priority: 10,
      isEnabled: true,
    });
    await db.exec(
      `CREATE TRIGGER reject_rule_category_delete BEFORE DELETE ON categories
       WHEN OLD.id = '${category.id}'
       BEGIN SELECT RAISE(ABORT, 'rule delete rejected'); END`,
    );

    await expect(deleteCategory(db, category.id)).rejects.toThrow('rule delete rejected');

    expect((await listCategories(db)).some((item) => item.id === category.id)).toBe(true);
    const rulesAfter = await listCustomSmsRules(db);
    expect(rulesAfter.find((item) => item.id === rule.id)?.categoryId).toBe(category.id);
  });

  it('deletes a category with no associated custom SMS rules', async () => {
    const category = await createCategory(db, {
      name: 'No Rules Category',
      kind: 'expense',
      icon: 'other',
      color: CATEGORY_COLORS[0],
    });

    await deleteCategory(db, category.id);

    expect((await listCategories(db)).some((item) => item.id === category.id)).toBe(false);
  });
});
