import { nowIso } from '../../../shared/utils/dates';
import { resolveIconId } from '../../../shared/utils/icons';
import { createId } from '../../../shared/utils/ids';
import { ValidationError } from '../../../shared/utils/validation';
import type { Category, CategoryKind } from '../../../shared/types/domain';
import type { DbClient } from '../connection/adapter';
import { mapCategory, type CategoryRow } from '../mappers';
import { notifyDataChanged } from '../initialization/notify';

const DEFAULT_OTHER_SORT_ORDER: Record<CategoryKind, number> = {
  expense: 20,
  income: 7,
};

const DEFAULT_OTHER_NAME: Record<CategoryKind, string> = {
  expense: 'Other',
  income: 'Other Income',
};

export function isProtectedDefaultCategory(category: Category): boolean {
  return category.sortOrder === DEFAULT_OTHER_SORT_ORDER[category.kind];
}

export async function listCategories(
  db: DbClient,
  kind?: CategoryKind,
  includeArchived = true,
): Promise<Category[]> {
  const rows = kind
    ? await db.all<CategoryRow>(
        includeArchived
          ? 'SELECT * FROM categories WHERE kind = ? ORDER BY is_archived ASC, sort_order ASC, name COLLATE NOCASE ASC'
          : 'SELECT * FROM categories WHERE kind = ? AND is_archived = 0 ORDER BY sort_order ASC, name COLLATE NOCASE ASC',
        [kind],
      )
    : await db.all<CategoryRow>(
        includeArchived
          ? 'SELECT * FROM categories ORDER BY kind ASC, is_archived ASC, sort_order ASC'
          : 'SELECT * FROM categories WHERE is_archived = 0 ORDER BY kind ASC, sort_order ASC',
      );
  return rows.map(mapCategory);
}

export async function getCategory(db: DbClient, id: string): Promise<Category | undefined> {
  const row = await db.get<CategoryRow>('SELECT * FROM categories WHERE id = ?', [id]);
  return row ? mapCategory(row) : undefined;
}

export async function createCategory(
  db: DbClient,
  input: { name: string; kind: CategoryKind; icon: string; color: string },
): Promise<Category> {
  if (!input.name.trim()) {
    throw new ValidationError('Category name is required');
  }
  const timestamp = nowIso();
  const maxSort = await db.get<{ sort_order: number }>(
    'SELECT COALESCE(MAX(sort_order), 0) as sort_order FROM categories WHERE kind = ?',
    [input.kind],
  );
  const category: Category = {
    id: createId(),
    name: input.name.trim(),
    kind: input.kind,
    icon: resolveIconId(input.icon),
    color: input.color,
    isArchived: false,
    sortOrder: (maxSort?.sort_order ?? 0) + 1,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  await db.run(
    `INSERT INTO categories (id, name, kind, icon, color, is_archived, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)`,
    [
      category.id,
      category.name,
      category.kind,
      category.icon,
      category.color,
      category.sortOrder,
      timestamp,
      timestamp,
    ],
  );
  await notifyDataChanged('categories');
  return category;
}

export async function updateCategory(
  db: DbClient,
  id: string,
  input: { name: string; icon: string; color: string },
): Promise<void> {
  if (!input.name.trim()) {
    throw new ValidationError('Category name is required');
  }
  await db.run('UPDATE categories SET name = ?, icon = ?, color = ?, updated_at = ? WHERE id = ?', [
    input.name.trim(),
    resolveIconId(input.icon),
    input.color,
    nowIso(),
    id,
  ]);
  await notifyDataChanged('categories');
}

export async function archiveCategory(db: DbClient, id: string, archived: boolean): Promise<void> {
  await db.run('UPDATE categories SET is_archived = ?, updated_at = ? WHERE id = ?', [
    archived ? 1 : 0,
    nowIso(),
    id,
  ]);
  await notifyDataChanged('categories');
}

export async function deleteCategory(db: DbClient, id: string): Promise<void> {
  await db.withExclusiveTransaction(async (transactionDb) => {
    const category = await transactionDb.get<CategoryRow>('SELECT * FROM categories WHERE id = ?', [
      id,
    ]);
    if (!category) throw new ValidationError('Category no longer exists');
    const mappedCategory = mapCategory(category);
    if (isProtectedDefaultCategory(mappedCategory)) {
      throw new ValidationError('The default Other category cannot be deleted');
    }

    const other = await transactionDb.get<{ id: string }>(
      'SELECT id FROM categories WHERE kind = ? AND sort_order = ?',
      [mappedCategory.kind, DEFAULT_OTHER_SORT_ORDER[mappedCategory.kind]],
    );
    if (!other)
      throw new ValidationError(
        `The default ${DEFAULT_OTHER_NAME[mappedCategory.kind]} category is unavailable`,
      );

    await transactionDb.run('UPDATE transactions SET category_id = ? WHERE category_id = ?', [
      other.id,
      id,
    ]);
    await transactionDb.run(
      'UPDATE recurring_transactions SET category_id = ? WHERE category_id = ?',
      [other.id, id],
    );
    await transactionDb.run(
      'UPDATE pending_sms_transactions SET category_id = ? WHERE category_id = ?',
      [other.id, id],
    );
    await transactionDb.run('UPDATE custom_sms_rules SET category_id = ? WHERE category_id = ?', [
      other.id,
      id,
    ]);

    const budgets = await transactionDb.all<{
      year_month: string;
      amount_paise: number;
      created_at: string;
    }>('SELECT year_month, amount_paise, created_at FROM monthly_budgets WHERE category_id = ?', [
      id,
    ]);
    for (const budget of budgets) {
      await transactionDb.run(
        `INSERT INTO monthly_budgets (
           id, category_id, year_month, amount_paise, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(category_id, year_month) DO UPDATE SET
           amount_paise = monthly_budgets.amount_paise + excluded.amount_paise,
           updated_at = excluded.updated_at`,
        [createId(), other.id, budget.year_month, budget.amount_paise, budget.created_at, nowIso()],
      );
    }
    await transactionDb.run('DELETE FROM monthly_budgets WHERE category_id = ?', [id]);
    await transactionDb.run('DELETE FROM categories WHERE id = ?', [id]);
  });
  await notifyDataChanged('categories');
}
