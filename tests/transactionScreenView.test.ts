import { describe, expect, it, jest } from '@jest/globals';
import { createElement } from 'react';
import { View } from 'react-native';
import { TransactionScreenView } from '../src/features/transactions/screens/TransactionScreenView';
import { LIGHT } from '../src/shared/theme/makeStyles';
import type { makeStyles } from '../src/shared/theme/makeStyles';
import type { LedgerTransaction } from '../src/shared/types/domain';
import { createHookHarness } from './setup/hookTestRunner';

jest.mock('@expo/vector-icons', () => ({ MaterialCommunityIcons: () => null }));

const styles = {
  flex: {},
  transactionHeader: {},
  headerIcon: {},
  pageTitle: {},
  transactionFilters: {},
  searchInput: {},
  filterRow: {},
  amountFilterRow: {},
  amountFilterInput: {},
  dateFilterRow: {},
  card: {},
  muted: {},
  dateSeparator: {},
  dateSeparatorText: {},
  transactionResults: {},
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

describe('TransactionScreenView', () => {
  it('renders header, search, filters, and forwards callbacks', () => {
    const onBack = jest.fn();
    const onAdd = jest.fn();
    const onSearchChange = jest.fn();
    const onSelectType = jest.fn();
    const onSelectAccount = jest.fn();
    const onSelectCategory = jest.fn();

    const harness = createHookHarness(
      () =>
        TransactionScreenView({
          styles,
          colors: LIGHT,
          onBack,
          onAdd,
          search: '',
          onSearchChange,
          minimumAmount: '',
          onMinimumAmountChange: jest.fn(),
          maximumAmount: '',
          onMaximumAmountChange: jest.fn(),
          transactionTypeFilter: 'all',
          onSelectType,
          transactionAccountFilter: 'all',
          onSelectAccount,
          accountFilterOptions: [{ id: 'account-1', name: 'Main Account' }],
          transactionCategoryFilter: 'all',
          onSelectCategory,
          categories: [],
          transactionStart: '01 Jan 2026',
          onTransactionStartChange: jest.fn(),
          transactionEnd: '30 Dec 2026',
          onTransactionEndChange: jest.fn(),
          activeTransactions: [],
          paginatedLoading: false,
          paginatedHasMore: false,
          onLoadMore: jest.fn(),
          currentDate: '2026-12-30',
          renderTransactionList: () => createElement(View),
        }),
      undefined,
    );

    expect(
      findElements(harness.current, (element) => element.props?.children === 'Transactions'),
    ).toHaveLength(1);

    const back = findElements(
      harness.current,
      (element) => element.props?.accessibilityLabel === 'Back',
    )[0];
    const add = findElements(
      harness.current,
      (element) => element.props?.accessibilityLabel === 'Add transaction',
    )[0];
    back.props.onPress();
    add.props.onPress();
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onAdd).toHaveBeenCalledTimes(1);

    const search = findElements(
      harness.current,
      (element) => element.props?.accessibilityLabel === 'Search transactions',
    )[0];
    search.props.onChangeText('groceries');
    expect(onSearchChange).toHaveBeenCalledWith('groceries');
  });

  it('preserves FlatList data and pagination/load-more behavior', () => {
    const transaction = {
      id: 'tx-1',
      type: 'expense',
      amountPaise: 1000,
      categoryId: null,
      accountId: 'account-1',
      counterpartyAccountId: null,
      paymentMethod: 'upi',
      localDate: '2026-12-30',
      localTime: null,
      merchant: 'Market',
      note: null,
      loanId: null,
      linkedTransactionId: null,
      createdAt: '2026-12-30T12:00:00.000Z',
      updatedAt: '2026-12-30T12:00:00.000Z',
    } as LedgerTransaction;
    const onLoadMore = jest.fn();

    const harness = createHookHarness(
      () =>
        TransactionScreenView({
          styles,
          colors: LIGHT,
          onBack: jest.fn(),
          onAdd: jest.fn(),
          search: '',
          onSearchChange: jest.fn(),
          minimumAmount: '',
          onMinimumAmountChange: jest.fn(),
          maximumAmount: '',
          onMaximumAmountChange: jest.fn(),
          transactionTypeFilter: 'all',
          onSelectType: jest.fn(),
          transactionAccountFilter: 'all',
          onSelectAccount: jest.fn(),
          accountFilterOptions: [],
          transactionCategoryFilter: 'all',
          onSelectCategory: jest.fn(),
          categories: [],
          transactionStart: '01 Jan 2026',
          onTransactionStartChange: jest.fn(),
          transactionEnd: '30 Dec 2026',
          onTransactionEndChange: jest.fn(),
          activeTransactions: [transaction],
          paginatedLoading: false,
          paginatedHasMore: true,
          onLoadMore,
          currentDate: '2026-12-30',
          renderTransactionList: () => createElement(View),
        }),
      undefined,
    );

    const flatList = findElements(
      harness.current,
      (element) =>
        Array.isArray(element.props?.data) && element.props?.onEndReachedThreshold === 0.5,
    )[0];
    expect(flatList.props.data).toEqual([transaction]);
    expect(flatList.props.initialNumToRender).toBe(15);
    expect(flatList.props.maxToRenderPerBatch).toBe(10);
    expect(flatList.props.windowSize).toBe(7);
    expect(flatList.props.removeClippedSubviews).toBe(false);
    expect(flatList.props.onEndReachedThreshold).toBe(0.5);
    flatList.props.onEndReached();
    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });
});
