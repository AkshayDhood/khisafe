import React, { type ReactElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Switch } from 'react-native';
import { useRouter } from 'expo-router';
import { createSqlJsClient } from '../src/core/database/transactions/sqljs';
import type { DbClient } from '../src/core/database/connection/adapter';
import { migrate } from '../src/core/database/initialization/migrate';
import { seedIfEmpty } from '../src/core/database/initialization/seed';
import {
  archiveCategory,
  createCategory,
  listCategories,
} from '../src/core/database/repositories/categories';
import {
  createCustomSmsRule,
  getCustomSmsRule,
  listCustomSmsRules,
  updateCustomSmsRule,
  type CustomSmsRule,
} from '../src/core/database/repositories/smsRules';
import {
  getCustomSmsRulesEnabled,
  setCustomSmsRulesEnabled,
} from '../src/core/database/repositories/settings';
import {
  CustomSmsRulesCard,
  CustomSmsRulesListCard,
} from '../src/features/sms-import/screens/CustomSmsRulesCard';
import { CustomSmsCategoryPicker } from '../src/features/sms-import/screens/CustomSmsRuleEditScreen';
import SmsPageHeader from '../src/features/sms-import/screens/SmsPageHeader';
import Button from '../src/shared/components/Button/Button';
import { DARK, makeStyles } from '../src/shared/theme/makeStyles';

jest.mock('@expo/vector-icons', () => ({ MaterialCommunityIcons: 'Icon' }));
jest.mock('expo-router', () => ({ useRouter: jest.fn() }));
jest.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: 'SafeAreaView',
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
jest.mock('../src/shared/theme/useSheetSwipe', () => ({
  useSheetSwipe: () => ({ panHandlers: {}, sheetStyle: {} }),
}));
jest.mock('react-native', () => ({
  ...jest.requireActual<typeof import('react-native')>('react-native'),
  View: 'View',
  Text: 'Text',
  Pressable: 'Pressable',
  Switch: 'Switch',
  ScrollView: 'ScrollView',
  Modal: 'Modal',
  Animated: { View: 'AnimatedView' },
  Alert: { alert: jest.fn() },
}));

function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (!React.isValidElement<Record<string, unknown>>(node)) {
    return Array.isArray(node) ? node.flatMap(elements) : [];
  }
  return [node, ...elements(node.props.children as ReactNode)];
}

describe('custom SMS rule controls', () => {
  let db: DbClient;
  let rules: CustomSmsRule[];
  let action: Promise<boolean> | undefined;
  const styles = makeStyles(DARK);
  const dbAction = (operation: (client: DbClient) => Promise<void>) => {
    action = operation(db).then(() => true);
    return action;
  };
  const onRefresh = async () => {};
  const onBusyChange = () => {};

  beforeEach(async () => {
    db = await createSqlJsClient();
    await migrate(db);
    await seedIfEmpty(db);
    const categoryId = (await listCategories(db))[0]!.id;
    for (const [name, isEnabled] of [
      ['First', true],
      ['Second', false],
    ] as const) {
      await createCustomSmsRule(db, {
        name,
        keyword: name,
        matchType: 'contains',
        categoryId,
        transactionType: 'any',
        priority: 100,
        isEnabled,
      });
    }
    rules = await listCustomSmsRules(db);
    action = undefined;
  });

  it('navigates back to the previous screen, or home when there is no history', () => {
    const back = jest.fn<ReturnType<typeof useRouter>['back']>();
    const replace = jest.fn<ReturnType<typeof useRouter>['replace']>();
    const canGoBack = jest.fn<() => boolean>().mockReturnValue(true);
    jest.mocked(useRouter).mockReturnValue({
      back,
      replace,
      canGoBack,
      push: () => {},
      navigate: () => {},
      dismiss: () => {},
      dismissTo: () => {},
      dismissAll: () => {},
      canDismiss: () => false,
      setParams: () => {},
      reload: () => {},
      prefetch: () => {},
      setTransitionMode: () => {},
    });
    const header = elements(SmsPageHeader({ title: 'Custom SMS Rules', styles, colors: DARK }));
    const backButton = header.find((item) => item.props.accessibilityLabel === 'Back')!;
    (backButton.props.onPress as () => void)();
    expect(back).toHaveBeenCalledTimes(1);
    expect(replace).not.toHaveBeenCalled();
    canGoBack.mockReturnValue(false);
    (backButton.props.onPress as () => void)();
    expect(replace).toHaveBeenCalledWith('/');
  });

  function list(enabled: boolean, categories = [] as Awaited<ReturnType<typeof listCategories>>) {
    return elements(
      CustomSmsRulesListCard({
        styles,
        colors: DARK,
        rules,
        categories,
        rulesEnabled: enabled,
        busy: false,
        onBusyChange,
        dbAction,
        onEditRule: () => {},
        onAddRule: () => {},
        onRefresh,
      }),
    );
  }

  it('disables Add Rule and individual switches while the master is off', () => {
    const disabled = list(false);
    expect(disabled.find((item) => item.type === Button)?.props.disabled).toBe(true);
    expect(
      disabled.filter((item) => item.type === Switch).map((item) => item.props.disabled),
    ).toEqual([true, true]);
    const enabled = list(true);
    expect(enabled.find((item) => item.type === Button)?.props.disabled).toBe(false);
    expect(
      enabled.filter((item) => item.type === Switch).map((item) => item.props.disabled),
    ).toEqual([false, false]);
  });

  it('keeps long rule details visible and groups the actions without status text', async () => {
    const categories = await listCategories(db);
    const name = 'A long rule name '.repeat(8);
    const keyword = 'a long matching phrase '.repeat(8);
    rules = [{ ...rules[0]!, name, keyword }];
    const rendered = list(true, categories);
    const details = rendered.filter(
      (item) =>
        item.props.children === name ||
        (Array.isArray(item.props.children) && item.props.children.includes(keyword)),
    );
    expect(details).toHaveLength(2);
    expect(details.every((item) => item.props.numberOfLines === undefined)).toBe(true);
    expect(
      rendered.some(
        (item) => item.props.children === 'Enabled' || item.props.children === 'Disabled',
      ),
    ).toBe(false);
    const actions = rendered.find((item) => {
      const children = React.Children.toArray(item.props.children as ReactNode).filter(
        React.isValidElement,
      );
      return children.some((child) => child.type === Switch);
    })!;
    const labels = elements(actions)
      .map((item) => item.props.accessibilityLabel)
      .filter(Boolean);
    expect(labels).toEqual([`Enable ${name}`, `Edit ${name}`, `Delete ${name}`]);
  });

  it('persists master and individual changes independently', async () => {
    const disabledMaster = elements(
      CustomSmsRulesCard({
        styles,
        colors: DARK,
        dbAction,
        rulesEnabled: false,
        busy: false,
        onBusyChange,
        onRefresh,
      }),
    ).find((item) => item.type === Switch)!;
    (disabledMaster.props.onValueChange as (value: boolean) => void)(true);
    await action;
    expect(await getCustomSmsRulesEnabled(db)).toBe(true);
    const master = elements(
      CustomSmsRulesCard({
        styles,
        colors: DARK,
        dbAction,
        rulesEnabled: true,
        busy: false,
        onBusyChange,
        onRefresh,
      }),
    ).find((item) => item.type === Switch)!;
    (master.props.onValueChange as (value: boolean) => void)(false);
    await action;
    expect(await getCustomSmsRulesEnabled(db)).toBe(false);
    expect(await listCustomSmsRules(db)).toMatchObject(rules);

    await setCustomSmsRulesEnabled(db, true);
    const first = rules.find((rule) => rule.name === 'First')!;
    const second = rules.find((rule) => rule.name === 'Second')!;
    expect((await getCustomSmsRule(db, first.id))?.isEnabled).toBe(true);
    expect((await getCustomSmsRule(db, second.id))?.isEnabled).toBe(false);
    const disabledToggle = list(false).find(
      (item) => item.type === Switch && item.props.accessibilityLabel === 'Enable First',
    )!;
    action = undefined;
    (disabledToggle.props.onValueChange as (value: boolean) => void)(false);
    expect(action).toBeUndefined();
    const toggle = list(true).find(
      (item) => item.type === Switch && item.props.accessibilityLabel === 'Enable First',
    )!;
    (toggle.props.onValueChange as (value: boolean) => void)(false);
    await action;
    expect((await getCustomSmsRule(db, first.id))?.isEnabled).toBe(false);
    expect((await getCustomSmsRule(db, second.id))?.isEnabled).toBe(false);
    await updateCustomSmsRule(db, first.id, { name: 'Updated' });
    expect((await getCustomSmsRule(db, first.id))?.isEnabled).toBe(false);
    const secondToggle = list(true).find(
      (item) => item.type === Switch && item.props.accessibilityLabel === 'Enable Second',
    )!;
    (secondToggle.props.onValueChange as (value: boolean) => void)(true);
    await action;
    expect((await getCustomSmsRule(db, first.id))?.isEnabled).toBe(false);
    expect((await getCustomSmsRule(db, second.id))?.isEnabled).toBe(true);
    await setCustomSmsRulesEnabled(db, false);
    await setCustomSmsRulesEnabled(db, true);
    expect((await getCustomSmsRule(db, first.id))?.isEnabled).toBe(false);
    expect((await getCustomSmsRule(db, second.id))?.isEnabled).toBe(true);
  });

  it('shows names and properties of categories loaded from SQLite', async () => {
    const category = await createCategory(db, {
      name: 'Custom income',
      kind: 'income',
      icon: 'salary',
      color: '#123456',
    });
    const rule = await createCustomSmsRule(db, {
      name: 'Salary rule',
      keyword: 'Salary',
      matchType: 'contains',
      categoryId: category.id,
      transactionType: 'any',
      priority: 100,
    });
    rules = [rule];
    const archived = await createCategory(db, {
      name: 'Archived category',
      kind: 'expense',
      icon: 'food',
      color: '#654321',
    });
    await archiveCategory(db, archived.id, true);
    const loaded = await listCategories(db);
    expect(loaded.find((item) => item.id === category.id)).toMatchObject(category);
    const rendered = list(true, loaded);
    expect(
      rendered.some((item) => JSON.stringify(item.props.children).includes('Custom income')),
    ).toBe(true);
    expect(
      rendered.some((item) => item.props.name === 'cash' || item.props.name === 'cash-multiple'),
    ).toBe(true);
    const onSelect = jest.fn<(id: string) => void>();
    const picker = elements(
      CustomSmsCategoryPicker({
        visible: true,
        categories: loaded,
        categoryId: null,
        styles,
        colors: DARK,
        onClose: () => {},
        onSelect,
      }),
    );
    const categoryButtons = picker.filter(
      (item) =>
        item.props.accessibilityRole === 'button' && item.props.accessibilityLabel !== 'Close',
    );
    expect(categoryButtons).toHaveLength(loaded.length);
    const income = categoryButtons.find(
      (item) => item.props.accessibilityLabel === 'Custom income, income',
    )!;
    (income.props.onPress as () => void)();
    expect(onSelect).toHaveBeenCalledWith(category.id);
    expect(
      categoryButtons.find(
        (item) => item.props.accessibilityLabel === 'Archived category, expense, archived',
      )?.props.disabled,
    ).toBe(true);
    expect(styles.formSheet.backgroundColor).toBe(DARK.background);
  });
});
