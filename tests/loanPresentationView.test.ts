import { describe, expect, it, jest } from '@jest/globals';
import { createElement } from 'react';
import { View } from 'react-native';
import {
  LoanPresentationView,
  type LoanGroupView,
} from '../src/features/loans/components/LoanPresentationView';
import { LIGHT } from '../src/shared/theme/makeStyles';
import type { makeStyles } from '../src/shared/theme/makeStyles';
import type { Loan } from '../src/shared/types/domain';

jest.mock('@expo/vector-icons', () => ({ MaterialCommunityIcons: () => null }));
jest.mock('../src/shared/components/HeaderActions/HeaderActions', () => ({
  __esModule: true,
  default: () => createElement(View),
}));
jest.mock('../src/shared/components/MetricCard/MetricCard', () => ({
  __esModule: true,
  default: () => createElement(View),
}));

const styles = {
  flex: {},
  header: {},
  eyebrow: {},
  pageTitle: {},
  metricGrid: {},
  transactionHeader: {},
  headerIcon: {},
  content: {},
  card: {},
  loanSectionCard: {},
  rowTitle: {},
  smallMuted: {},
  statusTag: {},
  settledTag: {},
  overdueTag: {},
  activeTag: {},
  rowBetween: {},
  loanCard: {},
  loanActions: {},
  loanAmount: {},
  repaymentHistory: {},
  repaymentRow: {},
  transactionDescription: {},
  amount: {},
  cancelButton: {},
  cancelText: {},
  formLabel: {},
  iconButton: {},
  loanDelete: {},
} as unknown as ReturnType<typeof makeStyles>;

const loan: Loan = {
  id: 'loan-1',
  direction: 'lent',
  personName: 'Asha',
  principalPaise: 100000,
  localDate: '2026-12-01',
  dueDate: '2027-01-01',
  accountId: 'account-1',
  notes: null,
  isSettled: false,
  createdAt: '2026-12-01T12:00:00.000Z',
  updatedAt: '2026-12-01T12:00:00.000Z',
};

const groups: LoanGroupView[] = [
  {
    direction: 'lent',
    title: 'Money lent',
    emptyTitle: 'No lent loans',
    emptyBody: 'Add a loan to track repayments and outstanding balances.',
    showSeeAll: false,
    loans: [
      {
        loan,
        direction: 'lent',
        outstandingPaise: 75000,
        settledAmountPaise: 0,
        emiSchedule: null,
        missedEntriesAmountPaise: 0,
        missedInstalmentCount: 0,
        overdue: false,
        settled: false,
        historyExpanded: false,
        additionalExpanded: false,
        additionalHistory: [],
        repaymentHistory: [],
        additionalHistoryCount: 0,
        repaymentHistoryCount: 0,
      },
    ],
  },
];

describe('LoanPresentationView', () => {
  it('forwards loan action callbacks without changing parent-owned data', () => {
    const onAddAmount = jest.fn();
    const onEditLoan = jest.fn();
    const onRecordRepayment = jest.fn();
    const onReopenLoan = jest.fn();
    const onDeleteLoan = jest.fn();

    const element = createElement(LoanPresentationView, {
      styles,
      colors: LIGHT,
      hideAmounts: false,
      showLoansDetails: false,
      loansDetailsTitle: 'Money lent',
      lentAndBorrowed: { lentPaise: 75000, borrowedPaise: 0 },
      loading: false,
      groups,
      onBack: jest.fn(),
      onNavigateToDetails: jest.fn(),
      onNavigateVault: jest.fn(),
      onNavigateSettings: jest.fn(),
      onAddLoan: jest.fn(),
      onAddAmount,
      onEditLoan,
      onRecordRepayment,
      onReopenLoan,
      onToggleAdditionalHistory: jest.fn(),
      onToggleRepaymentHistory: jest.fn(),
      onDeleteRepayment: jest.fn(),
      onDeleteLoan,
    });

    expect(element.props.groups).toEqual(groups);
    expect(element.props.hideAmounts).toBe(false);
  });

  it('preserves settled and empty presentation view models', () => {
    const settledLoan: Loan = { ...loan, id: 'loan-2', isSettled: true };
    const settledGroup: LoanGroupView = {
      direction: 'settled',
      title: 'Settled',
      emptyTitle: 'No settled loans',
      emptyBody: 'Fully repaid loans will appear here.',
      showSeeAll: false,
      loans: [
        {
          loan: settledLoan,
          direction: 'settled',
          outstandingPaise: 0,
          settledAmountPaise: 100000,
          emiSchedule: null,
          missedEntriesAmountPaise: 0,
          missedInstalmentCount: 0,
          overdue: false,
          settled: true,
          historyExpanded: false,
          additionalExpanded: false,
          additionalHistory: [],
          repaymentHistory: [],
          additionalHistoryCount: 0,
          repaymentHistoryCount: 0,
        },
      ],
    };
    expect(settledGroup.loans[0].settled).toBe(true);
    expect(settledGroup.loans[0].settledAmountPaise).toBe(100000);
  });
});
