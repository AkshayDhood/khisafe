import { describe, expect, it, jest } from '@jest/globals';
import { createElement, type ComponentProps } from 'react';
import { View } from 'react-native';
import { InvestmentPresentationView } from '../src/features/investments/components/InvestmentPresentationView';
import RdPendingScreen from '../src/features/investments/screens/RdPendingScreen';
import InvestmentActivityScreen from '../src/features/investments/screens/InvestmentActivityScreen';
import InvestmentsScreen from '../src/features/investments/screens/InvestmentsScreen';
import { makeInvestmentStyles } from '../src/features/investments/utils/investmentStyles';
import { LIGHT } from '../src/shared/theme/makeStyles';
import type { makeStyles } from '../src/shared/theme/makeStyles';
import type { InvestmentActivity, RecurringDepositPending } from '../src/shared/types/domain';

jest.mock('@expo/vector-icons', () => ({ MaterialCommunityIcons: () => null }));
jest.mock('../src/features/sms-import/screens/SmsPageHeader', () => ({
  __esModule: true,
  default: () => createElement(View),
}));
jest.mock('../src/features/investments/screens/RdPendingScreen', () => ({
  __esModule: true,
  default: () => createElement(View),
}));
jest.mock('../src/features/investments/screens/InvestmentActivityScreen', () => ({
  __esModule: true,
  default: () => createElement(View),
}));
jest.mock('../src/features/investments/screens/InvestmentsScreen', () => ({
  __esModule: true,
  default: () => createElement(View),
}));

const styles = {
  flex: {},
  content: {},
  header: {},
  eyebrow: {},
  pageTitle: {},
  card: {},
} as unknown as ReturnType<typeof makeStyles>;

const featureStyles = makeInvestmentStyles(LIGHT);

const emptyData = {
  fixedDeposits: [],
  recurringDeposits: [],
  rdTransactions: [],
  rdPending: [] as RecurringDepositPending[],
  mutualFunds: [],
  mfTransactions: [],
  mfSchedules: [],
  mfPending: [],
  mfValuations: [],
  investmentModules: [],
  investmentActivities: [] as InvestmentActivity[],
};

function createMainProps(): ComponentProps<typeof InvestmentsScreen> {
  return {
    deposits: [],
    recurringDeposits: [],
    rdTransactions: [],
    rdPending: [],
    mutualFunds: [],
    mfTransactions: [],
    mfSchedules: [],
    mfPending: [],
    mfValuations: [],
    modules: [],
    activities: [],
    openTarget: null,
    hideAmounts: false,
    globalNotificationsEnabled: true,
    colors: LIGHT,
    styles,
    onNestedChange: jest.fn(),
    onAddModule: jest.fn(async () => undefined),
    onSeeAllActivity: jest.fn(),
    onSelectActivity: jest.fn(),
    onCreate: jest.fn(async () => undefined),
    onUpdate: jest.fn(async () => undefined),
    onDelete: jest.fn(async () => undefined),
    onCloseEarly: jest.fn(async () => undefined),
    onReinvest: jest.fn(async () => undefined),
    onCreateRd: jest.fn(async () => undefined),
    onUpdateRd: jest.fn(async () => undefined),
    onDeleteRd: jest.fn(async () => undefined),
    onCloseRd: jest.fn(async () => undefined),
    onTogglePause: jest.fn(async () => undefined),
    onAddInstalment: jest.fn(async () => undefined),
    onToggleNotifications: jest.fn(async () => undefined),
    onDeleteTransaction: jest.fn(async () => undefined),
    onSeeAllPending: jest.fn(),
    onAcceptPending: jest.fn(async () => undefined),
    onEditPending: jest.fn(async () => undefined),
    onSkipPending: jest.fn(async () => undefined),
  };
}

describe('InvestmentPresentationView', () => {
  it('preserves rd-pending, activity, and main investment modes with discriminated props', () => {
    const rdActions = {
      onAcceptPending: jest.fn(async () => undefined),
      onEditPending: jest.fn(async () => undefined),
      onSkipPending: jest.fn(async () => undefined),
    };
    const rdPendingItem: RecurringDepositPending = {
      id: 'pending-1',
      rdId: 'rd-1',
      scheduledDate: '2026-12-15',
      amountPaise: 500000,
      createdAt: '2026-12-01T00:00:00.000Z',
    };

    const rdResult = InvestmentPresentationView({
      mode: 'rd-pending',
      styles,
      colors: LIGHT,
      featureStyles,
      investmentData: { ...emptyData, rdPending: [rdPendingItem] },
      snapshotData: null,
      hideAmounts: false,
      rdRouteId: 'rd-1',
      rdActions,
    });
    expect(rdResult.type).toBe(RdPendingScreen);
    expect(rdResult.props.pending).toEqual([rdPendingItem]);
    expect(rdResult.props.onAccept).toBe(rdActions.onAcceptPending);
    expect(rdResult.props.onEdit).toBe(rdActions.onEditPending);
    expect(rdResult.props.onSkip).toBe(rdActions.onSkipPending);

    const onSelectActivity = jest.fn();
    const activityResult = InvestmentPresentationView({
      mode: 'activity',
      styles,
      colors: LIGHT,
      featureStyles,
      investmentData: emptyData,
      snapshotData: null,
      hideAmounts: true,
      onSelectActivity,
    });
    expect(activityResult.type).toBe(InvestmentActivityScreen);
    expect(activityResult.props.hideAmounts).toBe(true);
    expect(activityResult.props.onSelect).toBe(onSelectActivity);

    const mainProps = createMainProps();
    const mainResult = InvestmentPresentationView({
      mode: 'investments',
      styles,
      colors: LIGHT,
      featureStyles,
      investmentData: emptyData,
      snapshotData: null,
      hideAmounts: false,
      mainKey: 'rd:rd-1',
      mainProps,
    });
    expect(mainResult.type).toBe(InvestmentsScreen);
    expect(mainResult.key).toBe('rd:rd-1');
    expect(mainResult.props.onSelectActivity).toBe(mainProps.onSelectActivity);
    expect(mainResult.props.onAddModule).toBe(mainProps.onAddModule);
  });

  it('renders loading skeletons when neither investmentData nor snapshotData is available', () => {
    const rdActions = {
      onAcceptPending: jest.fn(async () => undefined),
      onEditPending: jest.fn(async () => undefined),
      onSkipPending: jest.fn(async () => undefined),
    };

    const rdLoading = InvestmentPresentationView({
      mode: 'rd-pending',
      styles,
      colors: LIGHT,
      featureStyles,
      investmentData: null,
      snapshotData: null,
      hideAmounts: false,
      rdRouteId: undefined,
      rdActions,
    });
    expect(rdLoading.type).not.toBe(RdPendingScreen);

    const activityLoading = InvestmentPresentationView({
      mode: 'activity',
      styles,
      colors: LIGHT,
      featureStyles,
      investmentData: null,
      snapshotData: null,
      hideAmounts: false,
      onSelectActivity: jest.fn(),
    });
    expect(activityLoading.type).not.toBe(InvestmentActivityScreen);

    const mainLoading = InvestmentPresentationView({
      mode: 'investments',
      styles,
      colors: LIGHT,
      featureStyles,
      investmentData: null,
      snapshotData: null,
      hideAmounts: false,
      mainProps: createMainProps(),
    });
    expect(mainLoading.type).not.toBe(InvestmentsScreen);
  });
});
