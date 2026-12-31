import { describe, expect, it, jest } from '@jest/globals';
import { RecurringRemindersView } from '../src/presentation/components/RecurringRemindersView';
import { RecurringRemindersList } from '../src/features/settings/screens/SettingsManagementCards';
import { LIGHT } from '../src/shared/theme/makeStyles';
import type { makeStyles } from '../src/shared/theme/makeStyles';
import type { Category, RecurringTransaction } from '../src/shared/types/domain';
import { createHookHarness } from './setup/hookTestRunner';

jest.mock('@expo/vector-icons', () => ({ MaterialCommunityIcons: () => null }));

const styles = {
  flex: {},
  transactionHeader: {},
  headerIcon: {},
  pageTitle: {},
  content: {},
  reminderRow: { borderTopWidth: 1 },
  transactionDescription: {},
  rowTitle: {},
  smallMuted: {},
  amount: {},
  iconButton: {},
} as unknown as ReturnType<typeof makeStyles>;

function findElements(node: unknown, predicate: (element: any) => boolean): any[] {
  if (!node || typeof node !== 'object') return [];
  const element = node as { type?: unknown; props?: { children?: unknown } };
  const matches = predicate(element) ? [element] : [];
  const children = element.props?.children;
  if (Array.isArray(children)) {
    return [...matches, ...children.flatMap((child) => findElements(child, predicate))];
  }
  return [...matches, ...findElements(children, predicate)];
}

describe('RecurringRemindersView', () => {
  const dbAction = jest.fn(async () => true);
  const onBack = jest.fn();
  const onAdd = jest.fn();
  const onConfirmRecurring = jest.fn();

  it('renders the header and forwards back/add callbacks', () => {
    const harness = createHookHarness(
      () =>
        RecurringRemindersView({
          items: [],
          categories: [],
          hideAmounts: false,
          currentDate: '2026-12-30',
          styles,
          colors: LIGHT,
          dbAction,
          onBack,
          onAdd,
          onConfirmRecurring,
        }),
      undefined,
    );

    expect(
      findElements(harness.current, (element) => element.props?.children === 'Recurring Reminders'),
    ).toHaveLength(1);

    const back = findElements(
      harness.current,
      (element) => element.props?.accessibilityLabel === 'Back',
    )[0];
    const add = findElements(
      harness.current,
      (element) => element.props?.accessibilityLabel === 'Add recurring reminder',
    )[0];

    back.props.onPress();
    add.props.onPress();
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onAdd).toHaveBeenCalledTimes(1);
  });

  it('renders the existing list component for empty and non-empty states', () => {
    const empty = createHookHarness(
      () =>
        RecurringRemindersView({
          items: [],
          categories: [],
          hideAmounts: false,
          currentDate: '2026-12-30',
          styles,
          colors: LIGHT,
          dbAction,
          onBack,
          onAdd,
          onConfirmRecurring,
        }),
      undefined,
    );
    expect(
      findElements(empty.current, (element) => element.type === RecurringRemindersList),
    ).toHaveLength(1);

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
    const recurring: RecurringTransaction = {
      id: 'recurring-1',
      type: 'expense',
      amountPaise: 1000,
      categoryId: category.id,
      accountId: 'account-1',
      paymentMethod: 'cash',
      frequency: 'monthly',
      nextDueDate: '2026-12-30',
      notes: 'Groceries',
      isActive: true,
      lastNotifiedDate: null,
      createdAt: '2026-12-30T12:00:00.000Z',
      updatedAt: '2026-12-30T12:00:00.000Z',
    };

    const nonEmpty = createHookHarness(
      () =>
        RecurringRemindersView({
          items: [recurring],
          categories: [category],
          hideAmounts: false,
          currentDate: '2026-12-30',
          styles,
          colors: LIGHT,
          dbAction,
          onBack,
          onAdd,
          onConfirmRecurring,
        }),
      undefined,
    );
    const list = findElements(
      nonEmpty.current,
      (element) => element.type === RecurringRemindersList,
    )[0];
    expect(list.props.items).toEqual([recurring]);
  });

  it('forwards confirm-recurring callbacks', () => {
    const recurring: RecurringTransaction = {
      id: 'recurring-1',
      type: 'expense',
      amountPaise: 1000,
      categoryId: 'category-1',
      accountId: 'account-1',
      paymentMethod: 'cash',
      frequency: 'monthly',
      nextDueDate: '2026-12-30',
      notes: null,
      isActive: true,
      lastNotifiedDate: null,
      createdAt: '2026-12-30T12:00:00.000Z',
      updatedAt: '2026-12-30T12:00:00.000Z',
    };

    const harness = createHookHarness(
      () =>
        RecurringRemindersView({
          items: [recurring],
          categories: [],
          hideAmounts: false,
          currentDate: '2026-12-30',
          styles,
          colors: LIGHT,
          dbAction,
          onBack,
          onAdd,
          onConfirmRecurring,
        }),
      undefined,
    );
    const list = findElements(
      harness.current,
      (element) => element.type === RecurringRemindersList,
    )[0];
    list.props.onConfirmRecurring(recurring);
    expect(onConfirmRecurring).toHaveBeenCalledWith(recurring);
  });
});
