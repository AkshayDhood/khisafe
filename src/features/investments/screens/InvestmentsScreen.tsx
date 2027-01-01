import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useCallback, useLayoutEffect, useMemo, useState, type ComponentProps } from 'react';
import { Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Button from '../../../shared/components/Button/Button';
import Card from '../../../shared/components/Card/Card';
import SectionHeading from '../../../shared/components/SectionHeading/SectionHeading';
import type {
  InvestmentActivity,
  InvestmentModuleType,
  MutualFund,
  MutualFundInput,
  MutualFundPendingEntry,
  MutualFundRecurringSchedule,
  MutualFundTransaction,
  MutualFundTransactionType,
  MutualFundValuation,
  RecurringDeposit,
  RecurringDepositPending,
  RecurringDepositTransaction,
} from '../../../shared/types/domain';
import { toLocalDateString } from '../../../shared/utils/dates';
import { formatPaise } from '../../../shared/utils/format';
import InvestmentActivityRow from '../components/InvestmentActivityRow';
import PortfolioAllocationChart from '../components/PortfolioAllocationChart';
import { summarizeFixedDeposits } from '../services/fixedDeposits';
import { summarizeMutualFunds } from '../services/mutualFunds';
import {
  combineInvestmentSummaries,
  summarizeRecurringDeposits,
} from '../services/recurringDeposits';
import { makeInvestmentStyles } from '../utils/investmentStyles';
import { useLocalBackHandler } from '../../../navigation/AppBackHandler';
import FixedDepositScreen from './FixedDepositScreen';
import MutualFundsScreen from './MutualFundsScreen';
import RecurringDepositScreen from './RecurringDepositScreen';
import HeaderActions from '../../../shared/components/HeaderActions/HeaderActions';
import StickyScreenHeader from '../../../shared/components/StickyScreenHeader/StickyScreenHeader';

type FdProps = Omit<ComponentProps<typeof FixedDepositScreen>, 'onBack' | 'initialSelectedId'>;
type RdProps = Omit<
  ComponentProps<typeof RecurringDepositScreen>,
  | 'onBack'
  | 'initialSelectedId'
  | 'deposits'
  | 'transactions'
  | 'pending'
  | 'onCreate'
  | 'onUpdate'
  | 'onDelete'
  | 'onClose'
> & {
  onCreateRd: ComponentProps<typeof RecurringDepositScreen>['onCreate'];
  onUpdateRd: ComponentProps<typeof RecurringDepositScreen>['onUpdate'];
  onDeleteRd: ComponentProps<typeof RecurringDepositScreen>['onDelete'];
  onCloseRd: ComponentProps<typeof RecurringDepositScreen>['onClose'];
};

type Props = FdProps &
  RdProps & {
    recurringDeposits: RecurringDeposit[];
    rdTransactions: RecurringDepositTransaction[];
    rdPending: RecurringDepositPending[];
    mutualFunds?: MutualFund[];
    mfTransactions?: MutualFundTransaction[];
    mfSchedules?: MutualFundRecurringSchedule[];
    mfPending?: MutualFundPendingEntry[];
    mfValuations?: MutualFundValuation[];
    modules: InvestmentModuleType[];
    activities: InvestmentActivity[];
    openTarget?: string | null;
    onAddModule: (module: InvestmentModuleType) => Promise<void>;
    onSeeAllActivity: () => void;
    onSelectActivity: (activity: InvestmentActivity) => void;
    onNestedChange: (nested: boolean) => void;
    onCreateMf?: (input: MutualFundInput) => Promise<void>;
    onDeleteMf?: (id: string) => Promise<void>;
    onCloseMf?: (id: string) => Promise<void>;
    onToggleMfPause?: (id: string, paused: boolean) => Promise<void>;
    onToggleMfNotifications?: (id: string, enabled: boolean) => Promise<void>;
    onAddMfInvestment?: (
      id: string,
      input: {
        amountPaise: number;
        transactionDate: string;
        transactionType: MutualFundTransactionType;
        notes?: string | null;
      },
    ) => Promise<void>;
    onUpdateMfValuation?: (
      id: string,
      currentValuePaise: number,
      valuationDate: string,
    ) => Promise<void>;
    onDeleteMfTransaction?: (id: string) => Promise<void>;
    onAcceptMfPending?: (id: string) => Promise<void>;
    onEditMfPending?: (
      id: string,
      input: { amountPaise: number; scheduledDate: string },
    ) => Promise<void>;
    onDeleteMfPending?: (id: string) => Promise<void>;
    onSkipMfPending?: (id: string) => Promise<void>;
    onUpdateMf?: (id: string, input: MutualFundInput) => Promise<void>;
    onOpenVault?: () => void;
    onOpenSettings?: () => void;
  };

const MODULES: {
  type: InvestmentModuleType;
  title: string;
  subtitle: string;
  icon: 'bank-outline' | 'calendar-sync-outline' | 'chart-pie';
}[] = [
  {
    type: 'fd',
    title: 'Fixed Deposits',
    subtitle: 'Track lump-sum term deposits & maturity',
    icon: 'bank-outline',
  },
  {
    type: 'rd',
    title: 'Recurring Deposits',
    subtitle: 'Manage scheduled deposit installments',
    icon: 'calendar-sync-outline',
  },
  {
    type: 'mf',
    title: 'Mutual Funds',
    subtitle: 'Monitor SIPs, lumpsums & current value',
    icon: 'chart-pie',
  },
];

export default function InvestmentsScreen(props: Props) {
  const insets = useSafeAreaInsets();
  const {
    deposits = [],
    recurringDeposits = [],
    rdTransactions = [],
    rdPending = [],
    mutualFunds = [],
    mfTransactions = [],
    mfSchedules = [],
    mfPending = [],
    mfValuations = [],
    hideAmounts,
    colors,
    styles,
  } = props;
  const featureStyles = useMemo(() => makeInvestmentStyles(colors), [colors]);
  const today = toLocalDateString();
  const [target, setTarget] = useState<string | null>(props.openTarget ?? null);
  const [typeModal, setTypeModal] = useState(false);
  const [view, selectedId] = (target ?? '').split(':');
  const { onNestedChange } = props;
  useLayoutEffect(() => {
    onNestedChange(view === 'fd' || view === 'rd' || view === 'mf');
  }, [view, onNestedChange]);
  const back = useCallback(() => setTarget(null), []);
  useLocalBackHandler(view === 'fd' || view === 'rd' || view === 'mf', 1, back);

  if (view === 'fd') {
    return <FixedDepositScreen {...props} onBack={back} initialSelectedId={selectedId || null} />;
  }
  if (view === 'rd') {
    return (
      <RecurringDepositScreen
        {...props}
        deposits={recurringDeposits}
        transactions={rdTransactions}
        pending={rdPending}
        onCreate={props.onCreateRd}
        onUpdate={props.onUpdateRd}
        onDelete={props.onDeleteRd}
        onClose={props.onCloseRd}
        onBack={back}
        initialSelectedId={selectedId || null}
      />
    );
  }
  if (view === 'mf') {
    return (
      <MutualFundsScreen
        {...props}
        funds={mutualFunds}
        transactions={mfTransactions}
        schedules={mfSchedules}
        pending={mfPending}
        valuations={mfValuations}
        onCreate={props.onCreateMf ?? (async () => {})}
        onDelete={props.onDeleteMf ?? (async () => {})}
        onClose={props.onCloseMf ?? (async () => {})}
        onTogglePause={props.onToggleMfPause ?? (async () => {})}
        onToggleNotifications={props.onToggleMfNotifications ?? (async () => {})}
        onAddInvestment={props.onAddMfInvestment ?? (async () => {})}
        onUpdateValuation={props.onUpdateMfValuation ?? (async () => {})}
        onDeleteTransaction={props.onDeleteMfTransaction ?? (async () => {})}
        onAcceptPending={props.onAcceptMfPending ?? (async () => {})}
        onEditPending={props.onEditMfPending ?? (async () => {})}
        onDeletePending={props.onDeleteMfPending ?? props.onSkipMfPending ?? (async () => {})}
        onSkipPending={props.onDeleteMfPending ?? props.onSkipMfPending ?? (async () => {})}
        onUpdate={props.onUpdateMf ?? (async () => {})}
        onBack={back}
        initialSelectedId={selectedId || null}
      />
    );
  }

  const fdSummary = summarizeFixedDeposits(deposits, today);
  const rdSummary = summarizeRecurringDeposits(recurringDeposits, rdTransactions, today);
  const mfSummary = summarizeMutualFunds(mutualFunds, mfTransactions, mfSchedules, mfPending);

  const summary = combineInvestmentSummaries(
    {
      portfolioValuePaise: fdSummary.totalValuePaise,
      investedPaise: fdSummary.principalPaise,
      interestPaise: fdSummary.accumulatedInterestPaise,
      activeCount: fdSummary.activeCount,
    },
    rdSummary,
    {
      portfolioValuePaise: mfSummary.totalCurrentValuePaise,
      investedPaise: mfSummary.totalInvestedPaise,
      interestPaise: mfSummary.absoluteReturnsPaise,
      activeCount: mfSummary.activeFundCount,
    },
  );

  const overallReturnPct =
    summary.investedPaise > 0 ? (summary.interestPaise / summary.investedPaise) * 100 : null;
  const overallReturnSign = summary.interestPaise > 0 ? '+' : '';

  const added = MODULES.filter((item) => props.modules.includes(item.type));
  const available = MODULES.filter((item) => !added.includes(item));

  const moduleCount = (type: InvestmentModuleType) =>
    type === 'fd' ? deposits.length : type === 'rd' ? recurringDeposits.length : mutualFunds.length;

  const moduleValue = (type: InvestmentModuleType) =>
    type === 'fd'
      ? fdSummary.totalValuePaise
      : type === 'rd'
        ? rdSummary.portfolioValuePaise
        : mfSummary.totalCurrentValuePaise;

  const moduleTint = (type: InvestmentModuleType) =>
    type === 'fd'
      ? { bg: colors.accentSoft, fg: colors.accent, bar: colors.accentFill }
      : type === 'mf'
        ? { bg: colors.positiveSoft, fg: colors.positive, bar: colors.positive }
        : { bg: colors.warningSoft, fg: colors.warning, bar: colors.warning };

  const allocationItems = added
    .map((item) => ({
      ...item,
      valuePaise: moduleValue(item.type),
      tint: moduleTint(item.type),
    }))
    .filter((item) => item.valuePaise > 0);

  const recent = props.activities.slice(0, 3);

  const chooseModule = (type: InvestmentModuleType) => {
    setTypeModal(false);
    void props.onAddModule(type);
  };

  return (
    <View style={styles.screen}>
      <StickyScreenHeader>
        <View style={styles.header}>
          <View>
            <Text style={styles.eyebrow}>WEALTH & GROWTH</Text>
            <Text style={styles.pageTitle}>Investments</Text>
          </View>
          {props.onOpenVault && props.onOpenSettings ? (
            <HeaderActions
              styles={styles}
              colors={colors}
              onOpenVault={props.onOpenVault}
              onOpenSettings={props.onOpenSettings}
            />
          ) : null}
        </View>
      </StickyScreenHeader>
      <ScrollView
        contentContainerStyle={[styles.content, { paddingTop: 4 }]}
        showsVerticalScrollIndicator={false}
      >
        <View style={featureStyles.summaryCard}>
          <View style={featureStyles.summaryTopRow}>
            <Text style={featureStyles.summaryLabel}>Portfolio value</Text>
            {overallReturnPct !== null && !hideAmounts ? (
              <View style={featureStyles.heroBadge}>
                <Text style={featureStyles.heroBadgeText}>
                  {`${overallReturnSign}${overallReturnPct.toFixed(1)}%`}
                </Text>
              </View>
            ) : summary.activeCount > 0 ? (
              <View style={featureStyles.heroBadge}>
                <Text style={featureStyles.heroBadgeText}>{`${summary.activeCount} active`}</Text>
              </View>
            ) : null}
          </View>
          <Text
            style={featureStyles.summaryTotal}
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.7}
          >
            {formatPaise(summary.portfolioValuePaise, hideAmounts)}
          </Text>
          <View style={featureStyles.summaryDivider} />
          <View style={featureStyles.summaryValues}>
            <View style={featureStyles.summaryColumn}>
              <Text style={featureStyles.summarySubLabel}>Total invested</Text>
              <Text style={featureStyles.summarySubValue} numberOfLines={1} adjustsFontSizeToFit>
                {formatPaise(summary.investedPaise, hideAmounts)}
              </Text>
            </View>
            <View style={[featureStyles.summaryColumn, featureStyles.summaryRight]}>
              <Text style={featureStyles.summarySubLabel}>Accumulated returns</Text>
              <Text style={featureStyles.summarySubValue} numberOfLines={1} adjustsFontSizeToFit>
                {hideAmounts
                  ? '••••'
                  : `${overallReturnSign}${formatPaise(summary.interestPaise, false)}`}
              </Text>
            </View>
          </View>
        </View>

        {allocationItems.length > 0 && summary.portfolioValuePaise > 0 ? (
          <Card styles={styles}>
            <SectionHeading title="Allocation" styles={styles} />
            <PortfolioAllocationChart
              items={allocationItems.map((item) => ({
                id: item.type,
                label: item.title,
                shortLabel: item.type.toUpperCase(),
                valuePaise: item.valuePaise,
                color: item.tint.bar,
              }))}
              totalPaise={summary.portfolioValuePaise}
              hideAmounts={hideAmounts}
              colors={colors}
            />
          </Card>
        ) : null}

        {added.length === 0 ? (
          <Card styles={styles}>
            <View style={featureStyles.emptyState}>
              <View style={featureStyles.emptyIcon}>
                <MaterialCommunityIcons name="chart-line" size={28} color={colors.accent} />
              </View>
              <Text style={featureStyles.emptyTitle}>No investments added yet</Text>
              <Text style={featureStyles.emptyBody}>
                Keep your deposits, mutual funds, and estimated growth together in one place.
              </Text>
              <Button
                label="＋ Add Investment"
                onPress={() => setTypeModal(true)}
                styles={styles}
                colors={colors}
              />
            </View>
          </Card>
        ) : (
          <Card styles={styles}>
            <SectionHeading
              title="Investment Breakdown"
              actionLabel={available.length > 0 ? '＋ Add module' : undefined}
              onAction={available.length > 0 ? () => setTypeModal(true) : undefined}
              styles={styles}
            />
            {added.map((item, index) => {
              const tint = moduleTint(item.type);
              const valuePaise = moduleValue(item.type);
              const share =
                summary.portfolioValuePaise > 0
                  ? (valuePaise / summary.portfolioValuePaise) * 100
                  : 0;
              return (
                <Pressable
                  key={item.type}
                  accessibilityRole="button"
                  accessibilityLabel={`${item.title}. Tap for details.`}
                  style={({ pressed }) => [
                    featureStyles.depositCard,
                    index === 0 && featureStyles.depositCardFirst,
                    pressed && { opacity: 0.72 },
                  ]}
                  onPress={() => setTarget(item.type)}
                >
                  <View style={featureStyles.depositHeader}>
                    <View style={[featureStyles.bankIcon, { backgroundColor: tint.bg }]}>
                      <MaterialCommunityIcons name={item.icon} size={23} color={tint.fg} />
                    </View>
                    <View style={featureStyles.depositName}>
                      <Text style={styles.rowTitle}>{item.title}</Text>
                      <Text style={styles.smallMuted}>
                        {moduleCount(item.type)} {moduleCount(item.type) === 1 ? 'item' : 'items'}
                      </Text>
                    </View>
                    <View style={featureStyles.moduleValueBlock}>
                      <Text style={[styles.rowTitle, { fontVariant: ['tabular-nums'] }]}>
                        {formatPaise(valuePaise, hideAmounts)}
                      </Text>
                      {summary.portfolioValuePaise > 0 ? (
                        <Text style={featureStyles.moduleShareText}>
                          {hideAmounts ? '••%' : `${share.toFixed(1)}%`}
                        </Text>
                      ) : null}
                    </View>
                    <MaterialCommunityIcons name="chevron-right" size={20} color={colors.muted} />
                  </View>
                </Pressable>
              );
            })}
          </Card>
        )}

        {recent.length > 0 ? (
          <Card styles={styles}>
            <SectionHeading
              title="Recent Activity"
              actionLabel={props.activities.length > recent.length ? 'See All' : undefined}
              onAction={props.onSeeAllActivity}
              styles={styles}
            />
            {recent.map((activity, index) => (
              <InvestmentActivityRow
                key={activity.id}
                activity={activity}
                hideAmounts={hideAmounts}
                colors={colors}
                styles={styles}
                featureStyles={featureStyles}
                onPress={props.onSelectActivity}
                index={index}
              />
            ))}
          </Card>
        ) : null}
      </ScrollView>

      <Modal
        visible={typeModal}
        transparent
        animationType="fade"
        onRequestClose={() => setTypeModal(false)}
      >
        <Pressable style={styles.modalBackdrop} onPress={() => setTypeModal(false)}>
          <Pressable
            style={[styles.formSheet, { paddingBottom: insets.bottom + 8, paddingHorizontal: 18 }]}
            onPress={(e) => e.stopPropagation()}
          >
            <View style={styles.modalHandle} />
            <View style={featureStyles.modalHeader}>
              <Text style={styles.modalTitle}>Add investment</Text>
              <Text style={featureStyles.modalSubtitle}>
                Choose an investment module to start tracking
              </Text>
            </View>
            {available.map((item, index) => {
              const tint = moduleTint(item.type);
              return (
                <Pressable
                  key={item.type}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    featureStyles.depositCard,
                    index === 0 && featureStyles.depositCardFirst,
                    pressed && { opacity: 0.72 },
                  ]}
                  onPress={() => chooseModule(item.type)}
                >
                  <View style={featureStyles.depositHeader}>
                    <View style={[featureStyles.bankIcon, { backgroundColor: tint.bg }]}>
                      <MaterialCommunityIcons name={item.icon} size={23} color={tint.fg} />
                    </View>
                    <View style={featureStyles.depositName}>
                      <Text style={styles.rowTitle}>{item.title}</Text>
                      <Text style={featureStyles.addOptionSubtitle}>{item.subtitle}</Text>
                    </View>
                    <MaterialCommunityIcons name="chevron-right" size={20} color={colors.muted} />
                  </View>
                </Pressable>
              );
            })}
            <Pressable style={styles.cancelButton} onPress={() => setTypeModal(false)}>
              <Text style={styles.cancelText}>Cancel</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}
