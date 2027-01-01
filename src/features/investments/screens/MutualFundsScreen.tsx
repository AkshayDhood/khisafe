import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useCallback, useMemo, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { showAppAlert } from '../../../shared/components/AppDialog';
import { useLocalBackHandler } from '../../../navigation/AppBackHandler';
import Button from '../../../shared/components/Button/Button';
import Card from '../../../shared/components/Card/Card';
import SectionHeading from '../../../shared/components/SectionHeading/SectionHeading';
import type { Palette } from '../../../shared/theme/makeStyles';
import { makeStyles } from '../../../shared/theme/makeStyles';
import type {
  MutualFund,
  MutualFundInput,
  MutualFundPendingEntry,
  MutualFundRecurringSchedule,
  MutualFundTransaction,
  MutualFundTransactionType,
  MutualFundValuation,
} from '../../../shared/types/domain';
import { formatDisplayDate } from '../../../shared/utils/dates';
import { formatPaise } from '../../../shared/utils/format';
import InvestmentStatusTag from '../components/InvestmentStatusTag';
import MfPendingCard from '../components/MfPendingCard';
import MfValuationForm from '../components/MfValuationForm';
import MutualFundDetails from '../components/MutualFundDetails';
import MutualFundForm from '../components/MutualFundForm';
import {
  calculateMutualFund,
  MF_CATEGORY_LABELS,
  summarizeMutualFunds,
} from '../services/mutualFunds';
import { makeInvestmentStyles } from '../utils/investmentStyles';
import HeaderActions from '../../../shared/components/HeaderActions/HeaderActions';
import StickyScreenHeader from '../../../shared/components/StickyScreenHeader/StickyScreenHeader';

type Props = {
  funds: MutualFund[];
  transactions: MutualFundTransaction[];
  schedules: MutualFundRecurringSchedule[];
  pending: MutualFundPendingEntry[];
  valuations: MutualFundValuation[];
  hideAmounts: boolean;
  globalNotificationsEnabled: boolean;
  colors: Palette;
  styles: ReturnType<typeof makeStyles>;
  initialSelectedId?: string | null;
  onBack: () => void;
  onCreate: (input: MutualFundInput) => Promise<void>;
  onUpdate: (id: string, input: MutualFundInput) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onClose: (id: string) => Promise<void>;
  onTogglePause: (id: string, paused: boolean) => Promise<void>;
  onToggleNotifications: (id: string, enabled: boolean) => Promise<void>;
  onAddInvestment: (
    id: string,
    input: {
      amountPaise: number;
      transactionDate: string;
      transactionType: MutualFundTransactionType;
      notes?: string | null;
    },
  ) => Promise<void>;
  onUpdateValuation: (
    id: string,
    currentValuePaise: number,
    valuationDate: string,
  ) => Promise<void>;
  onDeleteTransaction: (id: string) => Promise<void>;
  onAcceptPending: (id: string) => Promise<void>;
  onEditPending: (
    id: string,
    input: { amountPaise: number; scheduledDate: string },
  ) => Promise<void>;
  onDeletePending?: (id: string) => Promise<void>;
  onSkipPending: (id: string) => Promise<void>;
  onOpenVault?: () => void;
  onOpenSettings?: () => void;
};

const showError = (title: string) => (cause: unknown) =>
  showAppAlert(title, cause instanceof Error ? cause.message : 'Please try again.');

export default function MutualFundsScreen(props: Props) {
  const {
    funds,
    transactions,
    schedules,
    pending,
    valuations,
    hideAmounts,
    globalNotificationsEnabled,
    colors,
    styles,
  } = props;

  const featureStyles = useMemo(() => makeInvestmentStyles(colors), [colors]);
  const [selectedId, setSelectedId] = useState<string | null>(props.initialSelectedId ?? null);
  const [formOpen, setFormOpen] = useState(false);
  const [editingFund, setEditingFund] = useState<MutualFund | null>(null);
  const [valuationOpen, setValuationOpen] = useState(false);

  const openNewForm = () => {
    setEditingFund(null);
    setFormOpen(true);
  };

  const openEditForm = (fund: MutualFund) => {
    if (fund.status === 'closed') return;
    setEditingFund(fund);
    setFormOpen(true);
  };

  const selected = funds.find((f) => f.id === selectedId);
  const closeDetails = useCallback(() => setSelectedId(null), []);
  useLocalBackHandler(!!selected, 2, closeDetails);

  const summary = summarizeMutualFunds(funds, transactions, schedules, pending);

  const form = formOpen ? (
    <MutualFundForm
      key={editingFund?.id ?? 'new'}
      fund={editingFund}
      schedule={editingFund ? (schedules.find((s) => s.mfId === editingFund.id) ?? null) : null}
      globalNotificationsEnabled={globalNotificationsEnabled}
      colors={colors}
      styles={styles}
      featureStyles={featureStyles}
      onClose={() => {
        setFormOpen(false);
        setEditingFund(null);
      }}
      onSave={async (input) => {
        if (editingFund) {
          await props.onUpdate(editingFund.id, input);
        } else {
          await props.onCreate(input);
        }
      }}
    />
  ) : null;

  if (selected) {
    const selectedSchedule = schedules.find((s) => s.mfId === selected.id) ?? null;
    const selectedTxs = transactions.filter((tx) => tx.mfId === selected.id);
    const selectedPending = pending.filter((item) => item.mfId === selected.id);
    const selectedValuations = valuations.filter((v) => v.mfId === selected.id);

    const confirmDelete = () =>
      showAppAlert(
        'Delete mutual fund?',
        `Delete ${selected.name} and all its transaction and valuation history? This cannot be undone.`,
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Delete',
            style: 'destructive',
            onPress: () =>
              void props
                .onDelete(selected.id)
                .then(() => setSelectedId(null))
                .catch(showError('Could not delete mutual fund')),
          },
        ],
      );

    const confirmClose = () =>
      showAppAlert(
        'Close mutual fund?',
        'No further SIP installments will be expected. Recorded investments are kept.',
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Close MF',
            style: 'destructive',
            onPress: () =>
              void props.onClose(selected.id).catch(showError('Could not close mutual fund')),
          },
        ],
      );

    return (
      <>
        <MutualFundDetails
          fund={selected}
          schedule={selectedSchedule}
          transactions={selectedTxs}
          pending={selectedPending}
          valuations={selectedValuations}
          hideAmounts={hideAmounts}
          globalNotificationsEnabled={globalNotificationsEnabled}
          colors={colors}
          styles={styles}
          featureStyles={featureStyles}
          onBack={closeDetails}
          onDelete={confirmDelete}
          onClose={confirmClose}
          onTogglePause={() => {
            if (selected.status === 'paused') {
              void props.onTogglePause(selected.id, false).catch(showError('Could not resume SIP'));
            } else {
              showAppAlert(
                'Pause SIP tracking?',
                'Future installment schedules and reminders will be paused within Khisafe only. This does not stop your bank payments.',
                [
                  { text: 'Cancel', style: 'cancel' },
                  {
                    text: 'Pause SIP',
                    onPress: () =>
                      void props
                        .onTogglePause(selected.id, true)
                        .catch(showError('Could not pause SIP')),
                  },
                ],
              );
            }
          }}
          onToggleNotifications={(enabled) =>
            void props
              .onToggleNotifications(selected.id, enabled)
              .catch(showError('Could not update reminders'))
          }
          onAddInvestment={(input) => props.onAddInvestment(selected.id, input)}
          onUpdateValuation={(currentValuePaise, valuationDate) =>
            props.onUpdateValuation(selected.id, currentValuePaise, valuationDate)
          }
          onDeleteTransaction={props.onDeleteTransaction}
          onAcceptPending={props.onAcceptPending}
          onEditPending={props.onEditPending}
          onDeletePending={props.onDeletePending ?? props.onSkipPending}
          onSkipPending={props.onDeletePending ?? props.onSkipPending}
          onEdit={() => openEditForm(selected)}
        />
        {form}
      </>
    );
  }

  const renderFundCard = (fund: MutualFund, index: number) => {
    const fundTxs = transactions.filter((t) => t.mfId === fund.id);
    const calc = calculateMutualFund(fund, fundTxs);
    const sign = calc.returnsPaise > 0 ? '+' : '';
    const schedule = schedules.find((s) => s.mfId === fund.id);

    return (
      <Pressable
        key={fund.id}
        accessibilityRole="button"
        accessibilityLabel={`${fund.name}. Tap for details.`}
        style={({ pressed }) => [
          featureStyles.depositCard,
          index === 0 && featureStyles.depositCardFirst,
          pressed && { opacity: 0.72 },
        ]}
        onPress={() => setSelectedId(fund.id)}
      >
        <View style={featureStyles.depositHeader}>
          <View style={[featureStyles.itemIcon, { backgroundColor: colors.positiveSoft }]}>
            <MaterialCommunityIcons name="chart-pie" size={20} color={colors.positive} />
          </View>
          <View style={featureStyles.depositName}>
            <Text numberOfLines={1} style={styles.rowTitle}>
              {fund.name}
            </Text>
            <Text style={styles.smallMuted}>
              {MF_CATEGORY_LABELS[fund.category] ?? fund.category} ·{' '}
              {fund.investmentType === 'sip' ? 'SIP' : 'Lumpsum'}
              {fund.closureDate ? ` · Closed ${formatDisplayDate(fund.closureDate)}` : ''}
            </Text>
          </View>
          <InvestmentStatusTag
            status={
              fund.status === 'paused' ? 'paused' : fund.status === 'closed' ? 'closed' : 'active'
            }
            colors={colors}
            styles={featureStyles}
          />
        </View>

        <View style={featureStyles.depositValueRow}>
          <View style={featureStyles.depositValueGroup}>
            <Text style={featureStyles.depositMetricLabel}>Current value</Text>
            <Text style={featureStyles.depositValue}>
              {formatPaise(fund.currentValuePaise, hideAmounts)}
            </Text>
          </View>
          <View style={featureStyles.depositValueGroupRight}>
            <Text style={featureStyles.depositMetricLabel}>Returns</Text>
            <Text
              style={[
                featureStyles.interestValue,
                {
                  color:
                    calc.returnsPaise > 0
                      ? colors.positive
                      : calc.returnsPaise < 0
                        ? colors.danger
                        : colors.muted,
                },
              ]}
            >
              {hideAmounts
                ? '••••'
                : `${sign}${formatPaise(calc.returnsPaise, false)} (${sign}${calc.returnPercentage.toFixed(1)}%)`}
            </Text>
          </View>
        </View>

        <View style={featureStyles.depositFooter}>
          <Text style={styles.smallMuted}>
            Invested: {formatPaise(calc.totalInvestedPaise, hideAmounts)}
            {fund.investmentType === 'sip' && schedule
              ? ` · ${formatPaise(schedule.amountPaise, hideAmounts)}/mo`
              : ''}
          </Text>
          {fund.valuationDate ? (
            <Text style={styles.smallMuted}>Valued {formatDisplayDate(fund.valuationDate)}</Text>
          ) : null}
        </View>
      </Pressable>
    );
  };

  const activeFunds = funds.filter((f) => f.status === 'active' || f.status === 'paused');
  const closedFunds = funds.filter((f) => f.status === 'closed');
  const lumpsumFunds = activeFunds.filter((f) => f.investmentType === 'lumpsum');
  const sipFunds = activeFunds.filter((f) => f.investmentType === 'sip');

  const returnSign = summary.absoluteReturnsPaise > 0 ? '+' : '';

  return (
    <View style={styles.screen}>
      <StickyScreenHeader>
        <View style={styles.header}>
          <Pressable
            style={styles.headerIcon}
            accessibilityRole="button"
            accessibilityLabel="Back to Investments"
            onPress={props.onBack}
          >
            <MaterialCommunityIcons name="arrow-left" size={22} color={colors.text} />
          </Pressable>
          <Text style={styles.pageTitle}>Mutual Funds</Text>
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
            <Text style={featureStyles.summaryLabel}>Total portfolio value</Text>
            {!hideAmounts && summary.totalInvestedPaise > 0 ? (
              <View style={featureStyles.heroBadge}>
                <Text style={featureStyles.heroBadgeText}>
                  {`${returnSign}${summary.returnPercentage.toFixed(1)}%`}
                </Text>
              </View>
            ) : null}
          </View>
          <Text
            style={featureStyles.summaryTotal}
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.7}
          >
            {formatPaise(summary.totalCurrentValuePaise, hideAmounts)}
          </Text>
          <View style={featureStyles.summaryDivider} />
          <View style={featureStyles.summaryValues}>
            <View style={featureStyles.summaryColumn}>
              <Text style={featureStyles.summarySubLabel}>Total invested</Text>
              <Text style={featureStyles.summarySubValue} numberOfLines={1} adjustsFontSizeToFit>
                {formatPaise(summary.totalInvestedPaise, hideAmounts)}
              </Text>
            </View>
            <View style={[featureStyles.summaryColumn, featureStyles.summaryRight]}>
              <Text style={featureStyles.summarySubLabel}>Absolute returns</Text>
              <Text style={featureStyles.summarySubValue} numberOfLines={1} adjustsFontSizeToFit>
                {hideAmounts
                  ? '••••'
                  : `${returnSign}${formatPaise(summary.absoluteReturnsPaise, false)} (${returnSign}${summary.returnPercentage.toFixed(2)}%)`}
              </Text>
            </View>
          </View>
          <View style={featureStyles.summaryMetaRow}>
            <View style={featureStyles.summaryColumn}>
              <Text style={featureStyles.summarySubLabel}>Active SIPs</Text>
              <Text style={featureStyles.summarySubValue} numberOfLines={1} adjustsFontSizeToFit>
                {summary.activeSipCount} (
                {formatPaise(summary.monthlySipCommitmentPaise, hideAmounts)}/mo)
              </Text>
            </View>
            <View style={[featureStyles.summaryColumn, featureStyles.summaryRight]}>
              <Text style={featureStyles.summarySubLabel}>Pending SIPs</Text>
              <Text style={featureStyles.summarySubValue} numberOfLines={1} adjustsFontSizeToFit>
                {summary.pendingSipCount > 0
                  ? `${summary.pendingSipCount} (${formatPaise(summary.pendingSipAmountPaise, hideAmounts)})`
                  : 'None'}
              </Text>
            </View>
          </View>
        </View>

        {activeFunds.length > 0 ? (
          <View style={{ marginTop: 4 }}>
            <Button
              label="Update Current Value"
              secondary
              onPress={() => setValuationOpen(true)}
              styles={styles}
              colors={colors}
            />
          </View>
        ) : null}

        {pending.length > 0 ? (
          <MfPendingCard
            pending={pending}
            funds={funds}
            hideAmounts={hideAmounts}
            limit={3}
            colors={colors}
            styles={styles}
            featureStyles={featureStyles}
            onAccept={props.onAcceptPending}
            onEdit={props.onEditPending}
            onDelete={props.onDeletePending ?? props.onSkipPending}
            onSkip={props.onDeletePending ?? props.onSkipPending}
          />
        ) : null}

        {funds.length === 0 ? (
          <Card styles={styles}>
            <SectionHeading title="Mutual Funds" styles={styles} />
            <View style={featureStyles.emptyState}>
              <View style={featureStyles.emptyIcon}>
                <MaterialCommunityIcons name="chart-pie" size={27} color={colors.accent} />
              </View>
              <Text style={featureStyles.emptyTitle}>No mutual funds added yet</Text>
              <Text style={featureStyles.emptyBody}>
                Track your lumpsum and monthly SIP investments in one place.
              </Text>
              <Button
                label="＋ Add Mutual Fund"
                onPress={openNewForm}
                styles={styles}
                colors={colors}
              />
            </View>
          </Card>
        ) : (
          <>
            {sipFunds.length > 0 ? (
              <Card styles={styles}>
                <SectionHeading
                  title={`SIP Investments (${sipFunds.length})`}
                  actionLabel="＋ Add MF"
                  onAction={openNewForm}
                  styles={styles}
                />
                {sipFunds.map(renderFundCard)}
              </Card>
            ) : null}

            {lumpsumFunds.length > 0 ? (
              <Card styles={styles}>
                <SectionHeading
                  title={`Lumpsum Investments (${lumpsumFunds.length})`}
                  actionLabel={sipFunds.length === 0 ? '＋ Add MF' : undefined}
                  onAction={sipFunds.length === 0 ? openNewForm : undefined}
                  styles={styles}
                />
                {lumpsumFunds.map(renderFundCard)}
              </Card>
            ) : null}

            {closedFunds.length > 0 ? (
              <Card styles={styles}>
                <SectionHeading
                  title={`Closed Mutual Funds (${closedFunds.length})`}
                  actionLabel={
                    sipFunds.length === 0 && lumpsumFunds.length === 0 ? '＋ Add MF' : undefined
                  }
                  onAction={
                    sipFunds.length === 0 && lumpsumFunds.length === 0 ? openNewForm : undefined
                  }
                  styles={styles}
                />
                {closedFunds.map(renderFundCard)}
              </Card>
            ) : null}
          </>
        )}
      </ScrollView>

      {form}

      {valuationOpen ? (
        <MfValuationForm
          funds={activeFunds}
          colors={colors}
          styles={styles}
          featureStyles={featureStyles}
          onClose={() => setValuationOpen(false)}
          onSave={props.onUpdateValuation}
        />
      ) : null}
    </View>
  );
}
