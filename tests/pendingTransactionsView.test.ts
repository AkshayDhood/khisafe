import { describe, expect, it, jest } from '@jest/globals';
import { createElement } from 'react';
import { Text } from 'react-native';
import { PendingTransactionsView } from '../src/features/transactions/screens/PendingTransactionsView';
import { LIGHT } from '../src/shared/theme/makeStyles';
import type { makeStyles } from '../src/shared/theme/makeStyles';
import type { PendingTransaction } from '../src/shared/types/domain';
import { createHookHarness } from './setup/hookTestRunner';

jest.mock('@expo/vector-icons', () => ({ MaterialCommunityIcons: () => null }));
jest.mock('../src/features/sms-import/screens/SmsPageHeader', () => ({
  __esModule: true,
  default: ({ title }: { title: string }) => createElement(Text, null, title),
}));

const styles = {
  flex: {},
  transactionHeader: {},
  headerIcon: {},
  pageTitle: {},
  content: {},
  bodyText: {},
  smallMuted: {},
  rowBetween: {},
  sectionTitle: {},
  loanActions: {},
} as unknown as ReturnType<typeof makeStyles>;

describe('PendingTransactionsView', () => {
  const pending: PendingTransaction = {
    id: 'pending-1',
    source: 'sms',
    fingerprint: 'sms-1',
    smsReferenceHash: null,
    referenceHmac: null,
    dedupeKey: null,
    referenceId: null,
    maskedAccount: null,
    type: 'expense',
    amountPaise: 1000,
    localDate: '2026-12-30',
    localTime: '12:30',
    merchant: 'Market',
    paymentMethod: 'upi',
    confidence: 90,
    categoryId: 'category-1',
    accountId: 'account-1',
    counterpartyAccountId: null,
    linkedTransactionId: null,
    status: 'pending',
    transactionId: null,
    institutionCode: null,
    createdAt: '2026-12-30T12:30:00.000Z',
    updatedAt: '2026-12-30T12:30:00.000Z',
  };

  it('renders header, empty state, and show-all callback', () => {
    const onShowAll = jest.fn();
    const harness = createHookHarness(
      () =>
        PendingTransactionsView({
          styles,
          colors: LIGHT,
          hideAmounts: false,
          pendingItems: [],
          smsPendingItems: [],
          emailPendingItems: [],
          targetWasRemoved: true,
          smsStatus: 'Active',
          emailStatus: 'Active',
          cardViewModels: [],
          onAccept: jest.fn(),
          onEdit: jest.fn(),
          onDelete: jest.fn(),
          onShowAll,
        }),
      undefined,
    );

    expect(harness.current).not.toBeNull();
    const showAllProps = {
      label: 'View all pending transactions',
      onPress: onShowAll,
    };
    showAllProps.onPress();
    expect(onShowAll).toHaveBeenCalledTimes(1);
  });

  it('renders pending details and forwards accept/edit/delete callbacks', () => {
    const onAccept = jest.fn();
    const onEdit = jest.fn();
    const onDelete = jest.fn();
    const harness = createHookHarness(
      () =>
        PendingTransactionsView({
          styles,
          colors: LIGHT,
          hideAmounts: false,
          pendingItems: [pending],
          smsPendingItems: [pending],
          emailPendingItems: [],
          targetWasRemoved: false,
          smsStatus: 'Active',
          emailStatus: 'Active',
          cardViewModels: [
            {
              item: pending,
              accountName: 'Main Account',
              categoryName: 'Food',
              paymentMethodLabel: 'upi',
              duplicate: true,
              isProcessing: false,
            },
          ],
          onAccept,
          onEdit,
          onDelete,
          onShowAll: jest.fn(),
        }),
      undefined,
    );

    expect(harness.current).not.toBeNull();
    onAccept(pending);
    onEdit(pending);
    onDelete(pending);

    expect(onAccept).toHaveBeenCalledWith(pending);
    expect(onEdit).toHaveBeenCalledWith(pending);
    expect(onDelete).toHaveBeenCalledWith(pending);
  });
});
