import { describe, expect, it, jest } from '@jest/globals';
import Button from '../src/shared/components/Button/Button';
import { LIGHT, makeStyles } from '../src/shared/theme/makeStyles';
import {
  AppLockedScreen,
  DatabaseLoadingScreen,
  InvestmentLoadErrorScreen,
  SnapshotErrorScreen,
} from '../src/presentation/components/AppStatusViews';
import { TransactionListView } from '../src/presentation/components/TransactionListView';
import { AccountDetailView } from '../src/presentation/components/AccountDetailView';
import { createHookHarness } from './setup/hookTestRunner';
import type { Account, LedgerTransaction } from '../src/shared/types/domain';

jest.mock('@expo/vector-icons', () => ({ MaterialCommunityIcons: () => null }));

const styles = {
  centered: {},
  title: {},
  muted: {},
  errorText: {},
  transactionRow: {},
  compactRow: {},
  categoryDot: {},
  transactionDescription: {},
  rowTitle: {},
  smallMuted: {},
  amount: {},
  positive: {},
  negative: {},
  iconButton: {},
  flex: {},
  transactionHeader: {},
  headerIcon: {},
  pageTitle: {},
  content: {},
} as unknown as ReturnType<typeof makeStyles>;

const insets = { top: 24, bottom: 34, left: 0, right: 0 };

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

describe('application status views', () => {
  it('renders the existing locked and loading text', () => {
    const unlock = jest.fn();
    const locked = createHookHarness(
      () =>
        AppLockedScreen({
          inTabNavigator: true,
          insets,
          styles,
          colors: LIGHT,
          onUnlock: unlock,
        }),
      undefined,
    );
    expect(
      findElements(locked.current, (element) => element.props?.children === 'Khisafe is locked'),
    ).toHaveLength(1);

    const button = findElements(locked.current, (element) => element.type === Button)[0];
    button.props.onPress();
    expect(unlock).toHaveBeenCalledTimes(1);

    const loading = createHookHarness(
      () =>
        DatabaseLoadingScreen({
          inTabNavigator: true,
          insets,
          styles,
          colors: LIGHT,
        }),
      undefined,
    );
    expect(
      findElements(
        loading.current,
        (element) => element.props?.accessibilityLabel === 'Loading Khisafe',
      ),
    ).toHaveLength(1);
  });

  it('preserves investment and snapshot error callbacks', () => {
    const retryInvestments = jest.fn();
    const investments = createHookHarness(
      () =>
        InvestmentLoadErrorScreen({
          inTabNavigator: true,
          insets,
          styles,
          colors: LIGHT,
          error: 'Unable',
          onRetry: retryInvestments,
        }),
      undefined,
    );
    const investmentButton = findElements(
      investments.current,
      (element) => element.type === Button,
    )[0];
    investmentButton.props.onPress();
    expect(retryInvestments).toHaveBeenCalledTimes(1);

    const retrySnapshot = jest.fn();
    const snapshot = createHookHarness(
      () =>
        SnapshotErrorScreen({
          inTabNavigator: true,
          insets,
          styles,
          colors: LIGHT,
          error: null,
          onRetry: retrySnapshot,
        }),
      undefined,
    );
    expect(
      findElements(
        snapshot.current,
        (element) => element.props?.children === 'Could not open your data',
      ),
    ).toHaveLength(1);
  });

  it('preserves transaction edit callbacks', () => {
    const onEdit = jest.fn();
    const onDelete = jest.fn();
    const item = {
      id: 'tx-1',
      type: 'expense',
      amountPaise: 1000,
      categoryId: null,
      accountId: null,
      counterpartyAccountId: null,
      paymentMethod: 'upi',
      localDate: '2026-12-30',
      localTime: null,
      merchant: 'Merchant',
      note: null,
      loanId: null,
      linkedTransactionId: null,
      createdAt: '2026-12-30T12:00:00.000Z',
      updatedAt: '2026-12-30T12:00:00.000Z',
    } as LedgerTransaction;
    const list = createHookHarness(
      () =>
        TransactionListView({
          items: [item],
          hideAmounts: false,
          accountMap: new Map(),
          categoryMap: new Map(),
          loanDirectionMap: new Map(),
          styles,
          colors: LIGHT,
          onEdit,
          onDelete,
        }),
      undefined,
    );
    const edit = findElements(
      list.current,
      (element) =>
        element.props?.accessibilityRole === 'button' &&
        String(element.props?.accessibilityLabel ?? '').includes('Tap to edit'),
    )[0];
    edit.props.onPress();
    expect(onEdit).toHaveBeenCalledWith(item);
  });

  it('preserves account-detail navigation and add callbacks', () => {
    const onGoBack = jest.fn();
    const onAddTransaction = jest.fn();
    const account = {
      id: 'account-1',
      name: 'Main Account',
      type: 'bank',
      openingBalancePaise: 0,
      creditLimitPaise: null,
      isArchived: false,
      institutionCode: null,
      institutionName: null,
      lastFourDigits: null,
      billingCycleClosingDay: null,
      paymentDueDay: null,
      advanceReminderEnabled: false,
      reminderDaysBefore: 3,
      dueDateReminderEnabled: false,
      createdAt: '2026-12-30T12:00:00.000Z',
      updatedAt: '2026-12-30T12:00:00.000Z',
    } as Account;
    const detail = createHookHarness(
      () =>
        AccountDetailView({
          account,
          balancePaise: 1000,
          hideAmounts: false,
          paginatedTransactions: {
            transactions: [],
            loading: false,
            hasMore: false,
            loadMore: () => undefined,
          },
          styles,
          colors: LIGHT,
          onGoBack,
          onAddTransaction,
          renderTransactionList: () => null,
        }),
      undefined,
    );
    const back = findElements(
      detail.current,
      (element) => element.props?.accessibilityLabel === 'Back',
    )[0];
    const add = findElements(
      detail.current,
      (element) => element.props?.accessibilityLabel === 'Add transaction',
    )[0];
    back.props.onPress();
    add.props.onPress();
    expect(onGoBack).toHaveBeenCalledTimes(1);
    expect(onAddTransaction).toHaveBeenCalledTimes(1);
  });
});
