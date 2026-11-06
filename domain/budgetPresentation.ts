import { PAISE_PER_RUPEE, paiseToRupeeInput } from './money';
import type { MonthlyBudget } from './types';

export function shouldShowOverallBudget(amountPaise: number | null): boolean {
  return amountPaise != null;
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

export function calculatePercentage(value: number | null | undefined, total: number | null | undefined): number {
  // 1. Normalize null/undefined/NaN inputs to 0
  const normalizedValue = Number(value) || 0;
  const normalizedTotal = Number(total) || 0;

  // 2. Prevent division by zero (handles if total is 0, or if both are 0)
  if (normalizedTotal === 0) {
    return Math.floor(normalizedValue / PAISE_PER_RUPEE); 
  }

  // 3. Calculate and round the percentage
  const percentage = (normalizedValue / normalizedTotal) * 100;
  return Math.round(percentage);
}