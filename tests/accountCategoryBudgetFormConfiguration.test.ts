import { describe, expect, it } from '@jest/globals';
import {
  buildBankPresetChoices,
  buildEditAccountInitialValues,
} from '../src/features/accounts/configuration/accountFormConfiguration';
import {
  buildAddCategoryFields,
  buildEditCategoryFields,
  buildEditCategoryInitialValues,
} from '../src/features/categories/configuration/categoryFormConfiguration';
import {
  buildBudgetFields,
  buildBudgetInitialValues,
} from '../src/features/budgets/configuration/budgetFormConfiguration';
import type { Account, Category, MonthlyBudget } from '../src/shared/types/domain';

describe('account, category, and budget form configuration', () => {
  it('preserves bank preset and account edit initial values', () => {
    const presets = buildBankPresetChoices();
    expect(presets[0]).toEqual({ label: 'Generic (no bank)', value: '' });
    expect(presets[presets.length - 1]).toEqual({
      label: 'Other bank',
      value: '__CUSTOM__',
    });

    const account: Account = {
      id: 'card-1',
      name: 'Main Card',
      type: 'credit_card',
      openingBalancePaise: 12500,
      creditLimitPaise: 500000,
      isArchived: false,
      institutionCode: null,
      institutionName: null,
      lastFourDigits: '1234',
      billingCycleClosingDay: 8,
      paymentDueDay: 28,
      advanceReminderEnabled: true,
      reminderDaysBefore: 5,
      dueDateReminderEnabled: true,
      createdAt: '2026-12-30T12:00:00.000Z',
      updatedAt: '2026-12-30T12:00:00.000Z',
    };
    expect(buildEditAccountInitialValues(account, '')).toMatchObject({
      name: 'Main Card',
      lastFourDigits: '1234',
      openingBalance: '125.00',
      creditLimit: '5000.00',
      advanceReminderEnabled: '1',
      ccReminderDaysBefore: '5',
    });
  });

  it('keeps cash separate through the generic no-bank preset', () => {
    const presets = buildBankPresetChoices();
    expect(presets[0]).toEqual({ label: 'Generic (no bank)', value: '' });
  });

  it('preserves category field definitions and edit initial values', () => {
    const addFields = buildAddCategoryFields();
    expect(addFields.map((field) => field.key)).toEqual(['name', 'kind', 'icon', 'color']);
    expect(buildEditCategoryFields().map((field) => field.key)).toEqual(['name', 'icon', 'color']);

    const category: Category = {
      id: 'category-1',
      name: 'Food',
      kind: 'expense',
      icon: 'food',
      color: '#123456',
      isArchived: false,
      sortOrder: 0,
      createdAt: '2026-12-30T12:00:00.000Z',
      updatedAt: '2026-12-30T12:00:00.000Z',
    };
    expect(buildEditCategoryInitialValues(category)).toEqual({
      name: 'Food',
      icon: 'food',
      color: '#123456',
    });
  });

  it('preserves budget field order and initial values', () => {
    const categories: Category[] = [
      {
        id: 'food',
        name: 'Food',
        kind: 'expense',
        icon: 'food',
        color: '#123456',
        isArchived: false,
        sortOrder: 0,
        createdAt: '2026-12-30T12:00:00.000Z',
        updatedAt: '2026-12-30T12:00:00.000Z',
      },
    ];
    expect(buildBudgetFields(categories).map((field) => field.key)).toEqual([
      'overall',
      'budget:food',
    ]);

    const budgets: MonthlyBudget[] = [
      {
        id: 'budget-1',
        categoryId: 'food',
        yearMonth: '2026-12',
        amountPaise: 200000,
        createdAt: '2026-12-30T12:00:00.000Z',
        updatedAt: '2026-12-30T12:00:00.000Z',
      },
    ];
    expect(buildBudgetInitialValues(budgets, 500000)).toEqual({
      overall: '5000.00',
      'budget:food': '2000.00',
    });
  });
});
