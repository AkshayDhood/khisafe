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
  icon: 'bank-outline' | 'calendar-sync-outline' | 'chart-pie';
}[] = [
  { type: 'fd', title: 'Fixed Deposits', icon: 'bank-outline' },
  { type: 'rd', title: 'Recurring Deposits', icon: 'calendar-sync-outline' },
  { type: 'mf', title: 'Mutual Funds', icon: 'chart-pie' },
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

  const mfSummary = summarizeMutualFunds(mutualFunds, mfTransactions, mfSchedules, mfPending);
  const summary = combineInvestmentSummaries(
    {
      ...(() => {
        const fd = summarizeFixedDeposits(deposits, today);
        return {
          portfolioValuePaise: fd.totalValuePaise,
          investedPaise: fd.principalPaise,
          interestPaise: fd.accumulatedInterestPaise,
          activeCount: fd.activeCount,
        };
      })(),
    },
    summarizeRecurringDeposits(recurringDeposits, rdTransactions, today),
    {
      portfolioValuePaise: mfSummary.totalCurrentValuePaise,
      investedPaise: mfSummary.totalInvestedPaise,
      interestPaise: mfSummary.absoluteReturnsPaise,
      activeCount: mfSummary.activeFundCount,
    },
  );
  const added = MODULES.filter((item) => props.modules.includes(item.type));
  const available = MODULES.filter((item) => !added.includes(item));
  const moduleCount = (type: InvestmentModuleType) =>
    type === 'fd' ? deposits.length : type === 'rd' ? recurringDeposits.length : mutualFunds.length;
  const recent = props.activities.slice(0, 3);

  const chooseModule = (type: InvestmentModuleType) => {
    setTypeModal(false);
    void props.onAddModule(type);
  };

  return (
    <>
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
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

        <View style={featureStyles.summaryCard}>
          <Text style={featureStyles.summaryLabel}>Portfolio value</Text>
          <Text style={featureStyles.summaryTotal}>
            {formatPaise(summary.portfolioValuePaise, hideAmounts)}
          </Text>
          <View style={featureStyles.summaryValues}>
            <View style={featureStyles.summaryColumn}>
              <Text style={featureStyles.summarySubLabel}>Total invested</Text>
              <Text style={featureStyles.summarySubValue}>
                {formatPaise(summary.investedPaise, hideAmounts)}
              </Text>
            </View>
            <View style={[featureStyles.summaryColumn, featureStyles.summaryRight]}>
              <Text style={featureStyles.summarySubLabel}>Accumulated interest</Text>
              <Text style={featureStyles.summarySubValue}>
                {formatPaise(summary.interestPaise, hideAmounts)}
              </Text>
            </View>
          </View>
        </View>

        {added.length === 0 ? (
          <Card styles={styles}>
            <View style={featureStyles.emptyState}>
              <View style={featureStyles.emptyIcon}>
                <MaterialCommunityIcons name="chart-line" size={27} color={colors.accent} />
              </View>
              <Text style={featureStyles.emptyTitle}>No investments added yet</Text>
              <Text style={featureStyles.emptyBody}>
                Keep your deposits and estimated growth together in one place.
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
              actionLabel={available.length > 0 ? 'Add module' : undefined}
              onAction={available.length > 0 ? () => setTypeModal(true) : undefined}
              styles={styles}
            />
            {added.map((item) => (
              <Pressable
                key={item.type}
                accessibilityRole="button"
                accessibilityLabel={`${item.title}. Tap for details.`}
                style={({ pressed }) => [featureStyles.depositCard, pressed && { opacity: 0.78 }]}
                onPress={() => setTarget(item.type)}
              >
                <View style={featureStyles.depositHeader}>
                  <View style={featureStyles.bankIcon}>
                    <MaterialCommunityIcons name={item.icon} size={24} color={colors.accent} />
                  </View>
                  <View style={featureStyles.depositName}>
                    <Text style={styles.rowTitle}>{item.title}</Text>
                    <Text style={styles.smallMuted}>{moduleCount(item.type)} added</Text>
                  </View>
                  <MaterialCommunityIcons name="chevron-right" size={22} color={colors.muted} />
                </View>
              </Pressable>
            ))}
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
            {recent.map((activity) => (
              <InvestmentActivityRow
                key={activity.id}
                activity={activity}
                hideAmounts={hideAmounts}
                colors={colors}
                styles={styles}
                featureStyles={featureStyles}
                onPress={props.onSelectActivity}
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
            <Text style={{ ...styles.modalTitle, textAlign: 'center', marginBottom: 10 }}>
              Add investment
            </Text>
            {available.map((item) => (
              <Pressable
                key={item.type}
                accessibilityRole="button"
                style={({ pressed }) => [featureStyles.depositCard, pressed && { opacity: 0.78 }]}
                onPress={() => chooseModule(item.type)}
              >
                <View style={featureStyles.depositHeader}>
                  <View style={featureStyles.bankIcon}>
                    <MaterialCommunityIcons name={item.icon} size={24} color={colors.accent} />
                  </View>
                  <Text style={[styles.rowTitle, featureStyles.depositName]}>{item.title}</Text>
                </View>
              </Pressable>
            ))}
            <Pressable style={styles.cancelButton} onPress={() => setTypeModal(false)}>
              <Text style={styles.cancelText}>Cancel</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>
    </>
  );
}
