import type { Choice, FormField } from '../../../shared/types/appTypes';
import type { Category } from '../../../shared/types/domain';
import { CATEGORY_COLORS, ICON_IDS } from '../../../shared/utils/icons';

export function buildCategoryKindChoices(): Choice[] {
  return [
    { label: 'Expense', value: 'expense' },
    { label: 'Income', value: 'income' },
  ];
}

export function buildCategoryIconChoices(): Choice[] {
  return ICON_IDS.map((value) => ({ label: value, value }));
}

export function buildCategoryColorChoices(): Choice[] {
  return CATEGORY_COLORS.map((value) => ({ label: value, value }));
}

export function buildAddCategoryFields(): FormField[] {
  return [
    { key: 'name', label: 'Category name', placeholder: 'Enter a name' },
    { key: 'kind', label: 'Category type', options: buildCategoryKindChoices() },
    { key: 'icon', label: 'Icon', options: buildCategoryIconChoices() },
    { key: 'color', label: 'Color', options: buildCategoryColorChoices() },
  ];
}

export function buildEditCategoryFields(): FormField[] {
  return [
    { key: 'name', label: 'Category name' },
    { key: 'icon', label: 'Icon', options: buildCategoryIconChoices() },
    { key: 'color', label: 'Color', options: buildCategoryColorChoices() },
  ];
}

export function buildEditCategoryInitialValues(category: Category): Record<string, string> {
  return {
    name: category.name,
    icon: category.icon,
    color: category.color,
  };
}
