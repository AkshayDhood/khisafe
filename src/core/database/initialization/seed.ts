import { nowIso } from '../../../shared/utils/dates';
import { CATEGORY_COLORS } from '../../../shared/utils/icons';
import { createId } from '../../../shared/utils/ids';
import type { AccountType, CategoryKind } from '../../../shared/types/domain';
import type { DbClient } from '../connection/adapter';

const EXPENSE_CATEGORIES: { name: string; icon: string }[] = [
  { name: 'Groceries', icon: 'cart' },
  { name: 'Fuel', icon: 'gas' },
  { name: 'Food & Dining', icon: 'food' },
  { name: 'Transport', icon: 'transport' },
  { name: 'Rent & Home', icon: 'home' },
  { name: 'Electricity & Bills', icon: 'bills' },
  { name: 'Shopping', icon: 'shopping' },
  { name: 'Healthcare', icon: 'healthcare' },
  { name: 'Entertainment', icon: 'entertainment' },
  { name: 'Education', icon: 'education' },
  { name: 'Mobile & Internet', icon: 'phone' },
  { name: 'Travel', icon: 'travel' },
  { name: 'Clothing', icon: 'clothing' },
  { name: 'Repairs', icon: 'repairs' },
  { name: 'Insurance', icon: 'insurance' },
  { name: 'Subscriptions', icon: 'subscriptions' },
  { name: 'Personal Care', icon: 'personal-care' },
  { name: 'Fitness', icon: 'fitness' },
  { name: 'Gifts', icon: 'gifts' },
  { name: 'Fees', icon: 'fees' },
  { name: 'Other', icon: 'other' },
];

const INCOME_CATEGORIES: { name: string; icon: string }[] = [
  { name: 'Salary', icon: 'salary' },
  { name: 'Freelance', icon: 'laptop' },
  { name: 'Business Income', icon: 'bank' },
  { name: 'Investment Income', icon: 'savings' },
  { name: 'Gifts', icon: 'gifts' },
  { name: 'Refunds', icon: 'receipt' },
  { name: 'Interest', icon: 'wallet' },
  { name: 'Other Income', icon: 'other' },
];

const ACCOUNTS: { name: string; type: AccountType }[] = [
  { name: 'Cash', type: 'cash' },
  { name: 'Bank Account', type: 'bank' },
  { name: 'Savings', type: 'savings' },
  { name: 'Credit Card', type: 'credit_card' },
];

export async function seedIfEmpty(db: DbClient): Promise<void> {
  const categoryCount = await db.get<{ count: number }>('SELECT COUNT(*) as count FROM categories');
  if (!categoryCount || categoryCount.count === 0) {
    await seedCategories(db, EXPENSE_CATEGORIES, 'expense');
    await seedCategories(db, INCOME_CATEGORIES, 'income');
  }

  const accountCount = await db.get<{ count: number }>('SELECT COUNT(*) as count FROM accounts');
  if (!accountCount || accountCount.count === 0) {
    const timestamp = nowIso();
    for (const account of ACCOUNTS) {
      await db.run(
        `INSERT INTO accounts (id, name, type, opening_balance_paise, credit_limit_paise, is_archived, created_at, updated_at)
         VALUES (?, ?, ?, 0, NULL, 0, ?, ?)`,
        [createId(), account.name, account.type, timestamp, timestamp],
      );
    }
  }

  await ensureSetting(db, 'hide_amounts', '0');
  await ensureSetting(db, 'theme_mode', 'system');
  await ensureSetting(db, 'default_expense_account_id', '');
  await ensureSetting(db, 'default_income_account_id', '');
  await ensureSetting(db, 'sms_detection_enabled', '0');
  await ensureSetting(db, 'sms_auto_add_transactions_enabled', '0');

  const vaultCategoryCount = await db.get<{ count: number }>(
    'SELECT COUNT(*) as count FROM vault_categories',
  );
  if (!vaultCategoryCount || vaultCategoryCount.count === 0) {
    const timestamp = nowIso();
    for (const name of ['Personal', 'Work', 'Banking', 'Important']) {
      await db.run(
        'INSERT INTO vault_categories (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)',
        [createId(), name, timestamp, timestamp],
      );
    }
  }
}

async function seedCategories(
  db: DbClient,
  items: { name: string; icon: string }[],
  kind: CategoryKind,
): Promise<void> {
  const timestamp = nowIso();
  for (const [index, item] of items.entries()) {
    await db.run(
      `INSERT INTO categories (id, name, kind, icon, color, is_archived, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)`,
      [
        createId(),
        item.name,
        kind,
        item.icon,
        CATEGORY_COLORS[index % CATEGORY_COLORS.length],
        index,
        timestamp,
        timestamp,
      ],
    );
  }
}

async function ensureSetting(db: DbClient, key: string, value: string): Promise<void> {
  const existing = await db.get<{ value: string }>('SELECT value FROM app_settings WHERE key = ?', [
    key,
  ]);
  if (!existing) {
    await db.run('INSERT INTO app_settings (key, value) VALUES (?, ?)', [key, value]);
  }
}
