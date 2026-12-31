import type { Category, MonthlyBudget } from '../../../shared/types/domain';
import type { FormField } from '../../../shared/types/appTypes';
import { monthlyBudgetFormValues } from '../helpers/budgetPresentation';

export function buildBudgetFields(expenseCategories: readonly Category[]): FormField[] {
  return [
    {
      key: 'overall',
      label: 'Overall monthly cap (₹)',
      placeholder: 'Optional',
      keyboardType: 'decimal-pad',
    },
    ...expenseCategories.map((category) => ({
      key: `budget:${category.id}`,
      label: `${category.name}${category.isArchived ? ' (archived)' : ''} budget (₹)`,
      placeholder: 'Optional',
      keyboardType: 'decimal-pad' as const,
    })),
  ];
}

export function buildBudgetInitialValues(
  budgets: readonly MonthlyBudget[],
  overallBudgetPaise: number | null,
): Record<string, string> {
  return monthlyBudgetFormValues([...budgets], overallBudgetPaise);
}
