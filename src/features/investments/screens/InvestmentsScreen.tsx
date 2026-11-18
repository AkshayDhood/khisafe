import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useCallback, useLayoutEffect, useMemo, useState, type ComponentProps } from 'react';
import { Modal, Pressable, ScrollView, Text, View } from 'react-native';
import Button from '../../../shared/components/Button/Button';
import Card from '../../../shared/components/Card/Card';
import SectionHeading from '../../../shared/components/SectionHeading/SectionHeading';
import type {
  InvestmentActivity,
  InvestmentModuleType,
  RecurringDeposit,
  RecurringDepositPending,
  RecurringDepositTransaction,
} from '../../../shared/types/domain';
import { toLocalDateString } from '../../../shared/utils/dates';
import { formatPaise } from '../../../shared/utils/format';
import InvestmentActivityRow from '../components/InvestmentActivityRow';
import { summarizeFixedDeposits } from '../services/fixedDeposits';
import {
  combineInvestmentSummaries,
  summarizeRecurringDeposits,
} from '../services/recurringDeposits';
import { makeInvestmentStyles } from '../utils/investmentStyles';
import { useLocalBackHandler } from '../../../navigation/AppBackHandler';
import FixedDepositScreen from './FixedDepositScreen';
import RecurringDepositScreen from './RecurringDepositScreen';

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
    modules: InvestmentModuleType[];
    activities: InvestmentActivity[];
    openTarget?: string | null;
    onAddModule: (module: InvestmentModuleType) => Promise<void>;
    onSeeAllActivity: () => void;
    onSelectActivity: (activity: InvestmentActivity) => void;
    onNestedChange: (nested: boolean) => void;
  };

const MODULES: {
  type: InvestmentModuleType;
  title: string;
  icon: 'bank-outline' | 'calendar-sync-outline';
}[] = [
  { type: 'fd', title: 'Fixed Deposits', icon: 'bank-outline' },
  { type: 'rd', title: 'Recurring Deposits', icon: 'calendar-sync-outline' },
];

export default function InvestmentsScreen(props: Props) {
  const { deposits, recurringDeposits, rdTransactions, rdPending, hideAmounts, colors, styles } =
    props;
  const featureStyles = useMemo(() => makeInvestmentStyles(colors), [colors]);
  const today = toLocalDateString();
  const [target, setTarget] = useState<string | null>(props.openTarget ?? null);
  const [typeModal, setTypeModal] = useState(false);
  const [view, selectedId] = (target ?? '').split(':');
  useLayoutEffect(() => {
    props.onNestedChange(view === 'fd' || view === 'rd');
  }, [view, props.onNestedChange]);
  const back = useCallback(() => setTarget(null), []);
  useLocalBackHandler(view === 'fd' || view === 'rd', 1, back);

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
  );
  const added = MODULES.filter((item) => props.modules.includes(item.type));
  const available = MODULES.filter((item) => !added.includes(item));
  const moduleCount = (type: InvestmentModuleType) =>
    type === 'fd' ? deposits.length : recurringDeposits.length;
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
          {available.length > 0 && added.length > 0 ? (
            <Button
              label="＋ Add"
              small
              onPress={() => setTypeModal(true)}
              styles={styles}
              colors={colors}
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
            <SectionHeading title="Investment Breakdown" styles={styles} />
            {added.map((item) => (
              <Pressable
                key={item.type}
                accessibilityRole="button"
                accessibilityLabel={`${item.title}. Tap for details.`}
                style={featureStyles.depositCard}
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
          <View style={styles.formSheet}>
            <Text style={styles.modalTitle}>Add investment</Text>
            {available.map((item) => (
              <Pressable
                key={item.type}
                accessibilityRole="button"
                style={featureStyles.depositCard}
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
            <Button
              label="Cancel"
              secondary
              onPress={() => setTypeModal(false)}
              styles={styles}
              colors={colors}
            />
          </View>
        </Pressable>
      </Modal>
    </>
  );
}
