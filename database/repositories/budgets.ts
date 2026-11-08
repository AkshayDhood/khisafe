import { nowIso, yearMonthOf, toLocalDateString } from '../../domain/dates';
import { createId } from '../../domain/ids';
import { requirePositivePaise, requireLocalDate } from '../../domain/validation';
import type { MonthlyBudget } from '../../domain/types';
import type { DbClient } from '../adapter';
import { mapBudget, type BudgetRow } from '../mappers';
import { notifyDataChanged } from '../notify';

export async function listBudgets(db: DbClient, yearMonth?: string): Promise<MonthlyBudget[]> {
  const month = yearMonth ?? yearMonthOf(toLocalDateString());
  const rows = await db.all<BudgetRow>(
    'SELECT * FROM monthly_budgets WHERE year_month = ? ORDER BY created_at ASC',
    [month],
  );
  return rows.map(mapBudget);
}

export async function listAllBudgets(db: DbClient): Promise<MonthlyBudget[]> {
  const rows = await db.all<BudgetRow>(
    'SELECT * FROM monthly_budgets ORDER BY year_month DESC, created_at ASC',
  );
  return rows.map(mapBudget);
}

export async function getOverallMonthlyBudget(db: DbClient, yearMonth: string): Promise<number> {
  requireLocalDate(`${yearMonth}-01`);
  const row = await db.get<{ value: string }>('SELECT value FROM app_settings WHERE key = ?', [
    `overall_monthly_budget_${yearMonth}`,
  ]);
  if (!row) return 0;
  const amountPaise = Number(row.value);
  if (!Number.isSafeInteger(amountPaise) || amountPaise < 0) {
    return 0;
  }
  return amountPaise;
}

export async function upsertOverallMonthlyBudget(
  db: DbClient,
  input: { yearMonth: string; amountPaise: number },
): Promise<void> {
  if (!Number.isSafeInteger(input.amountPaise) || input.amountPaise < 0) {
    throw new Error('Monthly budget must be a non-negative whole number of paise');
  }
  requireLocalDate(`${input.yearMonth}-01`);
  await db.run(
    `INSERT INTO app_settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [`overall_monthly_budget_${input.yearMonth}`, String(input.amountPaise)],
  );
  await notifyDataChanged();
}

export async function saveMonthlyBudget(
  db: DbClient,
  input: {
    yearMonth: string;
    overallAmountPaise: number | null;
    categoryBudgets: Array<{ categoryId: string; amountPaise: number | null }>;
  },
): Promise<void> {
  requireLocalDate(`${input.yearMonth}-01`);
  if (
    input.overallAmountPaise != null &&
    (!Number.isSafeInteger(input.overallAmountPaise) || input.overallAmountPaise < 0)
  ) {
    throw new Error('Monthly budget must be a non-negative whole number of paise');
  }
  for (const budget of input.categoryBudgets) {
    if (budget.amountPaise != null) requirePositivePaise(budget.amountPaise);
  }
  await db.withExclusiveTransaction(async (transactionDb) => {
    const timestamp = nowIso();
    for (const budget of input.categoryBudgets) {
      if (budget.amountPaise == null) {
        await transactionDb.run(
          'DELETE FROM monthly_budgets WHERE category_id = ? AND year_month = ?',
          [budget.categoryId, input.yearMonth],
        );
      } else {
        await transactionDb.run(
          `INSERT INTO monthly_budgets (id, category_id, year_month, amount_paise, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(category_id, year_month) DO UPDATE SET
             amount_paise = excluded.amount_paise, updated_at = excluded.updated_at`,
          [
            createId(),
            budget.categoryId,
            input.yearMonth,
            budget.amountPaise,
            timestamp,
            timestamp,
          ],
        );
      }
    }
    if (input.overallAmountPaise == null) {
      await transactionDb.run('DELETE FROM app_settings WHERE key = ?', [
        `overall_monthly_budget_${input.yearMonth}`,
      ]);
    } else {
      await transactionDb.run(
        `INSERT INTO app_settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        [`overall_monthly_budget_${input.yearMonth}`, String(input.overallAmountPaise)],
      );
    }
  });
  await notifyDataChanged();
}

export async function upsertBudget(
  db: DbClient,
  input: { categoryId: string; yearMonth: string; amountPaise: number; id?: string },
): Promise<MonthlyBudget> {
  requirePositivePaise(input.amountPaise);
  requireLocalDate(`${input.yearMonth}-01`);
  const existing = await db.get<BudgetRow>(
    'SELECT * FROM monthly_budgets WHERE category_id = ? AND year_month = ?',
    [input.categoryId, input.yearMonth],
  );
  const timestamp = nowIso();
  if (existing) {
    await db.run('UPDATE monthly_budgets SET amount_paise = ?, updated_at = ? WHERE id = ?', [
      input.amountPaise,
      timestamp,
      existing.id,
    ]);
    await notifyDataChanged();
    return mapBudget({ ...existing, amount_paise: input.amountPaise, updated_at: timestamp });
  }
  const budget: MonthlyBudget = {
    id: input.id ?? createId(),
    categoryId: input.categoryId,
    yearMonth: input.yearMonth,
    amountPaise: input.amountPaise,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  await db.run(
    `INSERT INTO monthly_budgets (id, category_id, year_month, amount_paise, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [budget.id, budget.categoryId, budget.yearMonth, budget.amountPaise, timestamp, timestamp],
  );
  await notifyDataChanged();
  return budget;
}

export async function deleteBudget(db: DbClient, id: string): Promise<void> {
  await db.run('DELETE FROM monthly_budgets WHERE id = ?', [id]);
  await notifyDataChanged();
}
