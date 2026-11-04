import { paiseToRupeeInput } from './money';
import type { MonthlyBudget } from './types';

export function shouldShowOverallBudget(amountPaise: number | null): boolean {
  return amountPaise != null && amountPaise > 0;
}

export function monthlyBudgetPreview(
  budgets: MonthlyBudget[],
  overallBudgetPaise: number | null,
  showAll: boolean,
): { hasOverallBudget: boolean; visibleBudgets: MonthlyBudget[]; hasMoreBudgets: boolean } {
  const hasOverallBudget = shouldShowOverallBudget(overallBudgetPaise);
  const visibleCount = hasOverallBudget ? 2 : 3;
  const visibleBudgets = showAll ? budgets : budgets.slice(0, visibleCount);
  return {
    hasOverallBudget,
    visibleBudgets,
    hasMoreBudgets: budgets.length > visibleBudgets.length,
  };
}

export function monthlyBudgetFormValues(
  budgets: MonthlyBudget[],
  overallBudgetPaise: number | null,
): Record<string, string> {
  const values: Record<string, string> = {
    overall: overallBudgetPaise == null ? '' : paiseToRupeeInput(overallBudgetPaise),
  };
  for (const budget of budgets) {
    values[`budget:${budget.categoryId}`] = paiseToRupeeInput(budget.amountPaise);
  }
  return values;
}
