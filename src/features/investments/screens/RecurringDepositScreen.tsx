import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useCallback, useMemo, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { showAppAlert } from '../../../shared/components/AppDialog';
import Button from '../../../shared/components/Button/Button';
import Card from '../../../shared/components/Card/Card';
import SectionHeading from '../../../shared/components/SectionHeading/SectionHeading';
import type { Palette } from '../../../shared/theme/makeStyles';
import { makeStyles } from '../../../shared/theme/makeStyles';
import type {
  RecurringDeposit,
  RecurringDepositInput,
  RecurringDepositInstalmentInput,
  RecurringDepositPending,
  RecurringDepositTransaction,
} from '../../../shared/types/domain';
import { formatDisplayDate, toLocalDateString } from '../../../shared/utils/dates';
import { formatPaise } from '../../../shared/utils/format';
import InvestmentStatusTag from '../components/InvestmentStatusTag';
import RdInstalmentForm from '../components/RdInstalmentForm';
import RdPendingCard from '../components/RdPendingCard';
import RecurringDepositDetails from '../components/RecurringDepositDetails';
import RecurringDepositForm from '../components/RecurringDepositForm';
import {
  calculateRecurringDeposit,
  recurringDepositFrequencyLabel,
  summarizeRecurringDeposits,
} from '../services/recurringDeposits';
import { makeInvestmentStyles } from '../utils/investmentStyles';
import { useLocalBackHandler } from '../../../navigation/AppBackHandler';
import HeaderActions from '../../../shared/components/HeaderActions/HeaderActions';
import StickyScreenHeader from '../../../shared/components/StickyScreenHeader/StickyScreenHeader';

type Props = {
  deposits: RecurringDeposit[];
  transactions: RecurringDepositTransaction[];
  pending: RecurringDepositPending[];
  hideAmounts: boolean;
  globalNotificationsEnabled: boolean;
  colors: Palette;
  styles: ReturnType<typeof makeStyles>;
  initialSelectedId?: string | null;
  onBack: () => void;
  onCreate: (input: RecurringDepositInput) => Promise<void>;
  onUpdate: (id: string, input: RecurringDepositInput) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onClose: (id: string) => Promise<void>;
  onTogglePause: (id: string, paused: boolean) => Promise<void>;
  onAddInstalment: (id: string, input: RecurringDepositInstalmentInput) => Promise<void>;
  onToggleNotifications: (id: string, enabled: boolean) => Promise<void>;
  onDeleteTransaction: (id: string) => Promise<void>;
  onSeeAllPending: (rdId?: string) => void;
  onAcceptPending: (id: string) => Promise<void>;
  onEditPending: (id: string, input: RecurringDepositInstalmentInput) => Promise<void>;
  onSkipPending: (id: string) => Promise<void>;
  onOpenVault?: () => void;
  onOpenSettings?: () => void;
};

const showError = (title: string) => (cause: unknown) =>
  showAppAlert(title, cause instanceof Error ? cause.message : 'Please try again.');

export default function RecurringDepositScreen(props: Props) {
  const {
    deposits,
    transactions,
    pending,
    hideAmounts,
    globalNotificationsEnabled,
    colors,
    styles,
  } = props;
  const featureStyles = useMemo(() => makeInvestmentStyles(colors), [colors]);
  const today = toLocalDateString();
  const [selectedId, setSelectedId] = useState<string | null>(props.initialSelectedId ?? null);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<RecurringDeposit | null>(null);
  const [premiumOpen, setPremiumOpen] = useState(false);
  const selected = deposits.find((deposit) => deposit.id === selectedId);
  const closeDetails = useCallback(() => setSelectedId(null), []);
  useLocalBackHandler(!!selected, 2, closeDetails);
  const txsFor = (id: string) => transactions.filter((tx) => tx.rdId === id);
  const calcFor = (rd: RecurringDeposit) => calculateRecurringDeposit(rd, txsFor(rd.id), today);
  const summary = summarizeRecurringDeposits(deposits, transactions, today);

  const openForm = (deposit: RecurringDeposit | null) => {
    setEditing(deposit);
    setFormOpen(true);
  };

  const form = formOpen ? (
    <RecurringDepositForm
      key={editing?.id ?? 'new'}
      deposit={editing}
      globalNotificationsEnabled={globalNotificationsEnabled}
      colors={colors}
      styles={styles}
      featureStyles={featureStyles}
      onClose={() => setFormOpen(false)}
      onSave={(input) => (editing ? props.onUpdate(editing.id, input) : props.onCreate(input))}
    />
  ) : null;

  if (selected) {
    const confirmDelete = () =>
      showAppAlert(
        'Delete recurring deposit?',
        `Delete the ${selected.bankName} recurring deposit and its history? This cannot be undone.`,
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Delete',
            style: 'destructive',
            onPress: () =>
              void props
                .onDelete(selected.id)
                .then(() => setSelectedId(null))
                .catch(showError('Could not delete recurring deposit')),
          },
        ],
      );
    const confirmClose = () =>
      showAppAlert(
        'Close recurring deposit?',
        'No further installments will be expected. Recorded installments are kept.',
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Close RD',
            style: 'destructive',
            onPress: () =>
              void props.onClose(selected.id).catch(showError('Could not close recurring deposit')),
          },
        ],
      );
    return (
      <>
        <RecurringDepositDetails
          deposit={selected}
          calculation={calcFor(selected)}
          transactions={txsFor(selected.id)}
          pending={pending.filter((item) => item.rdId === selected.id)}
          hideAmounts={hideAmounts}
          globalNotificationsEnabled={globalNotificationsEnabled}
          colors={colors}
          styles={styles}
          featureStyles={featureStyles}
          onBack={closeDetails}
          onEdit={() => openForm(selected)}
          onDelete={confirmDelete}
          onClose={confirmClose}
          onTogglePause={() => {
            if (selected.isPaused) {
              void props.onTogglePause(selected.id, false).catch(showError('Could not resume RD'));
            } else {
              showAppAlert(
                'Pause RD tracking?',
                'Future installment schedules and reminders will be paused within Khisafe only. This does not stop your bank RD or bank payments.',
                [
                  { text: 'Cancel', style: 'cancel' },
                  {
                    text: 'Pause RD',
                    onPress: () =>
                      void props
                        .onTogglePause(selected.id, true)
                        .catch(showError('Could not pause RD')),
                  },
                ],
              );
            }
          }}
          onAddPremium={() => setPremiumOpen(true)}
          onToggleNotifications={(enabled) =>
            void props
              .onToggleNotifications(selected.id, enabled)
              .catch(showError('Could not update reminders'))
          }
          onDeleteTransaction={props.onDeleteTransaction}
          onSeeAllPending={() => props.onSeeAllPending(selected.id)}
          onAcceptPending={props.onAcceptPending}
          onEditPending={props.onEditPending}
          onSkipPending={props.onSkipPending}
        />
        {premiumOpen ? (
          <RdInstalmentForm
            title="Add Premium"
            submitLabel="Add Premium"
            initialDate={today}
            initialAmountPaise={selected.instalmentPaise}
            colors={colors}
            styles={styles}
            featureStyles={featureStyles}
            onClose={() => setPremiumOpen(false)}
            onSubmit={(input) => props.onAddInstalment(selected.id, input)}
          />
        ) : null}
        {form}
      </>
    );
  }

  const card = (rd: RecurringDeposit, index: number) => {
    const calc = calcFor(rd);
    return (
      <Pressable
        key={rd.id}
        accessibilityRole="button"
        accessibilityLabel={`${rd.bankName} recurring deposit. ${calc.status}. Tap for details.`}
        style={({ pressed }) => [
          featureStyles.depositCard,
          index === 0 && featureStyles.depositCardFirst,
          pressed && { opacity: 0.72 },
        ]}
        onPress={() => setSelectedId(rd.id)}
      >
        <View style={featureStyles.depositHeader}>
          <View style={[featureStyles.itemIcon, { backgroundColor: colors.warningSoft }]}>
            <MaterialCommunityIcons name="calendar-sync-outline" size={20} color={colors.warning} />
          </View>
          <View style={featureStyles.depositName}>
            <Text numberOfLines={1} style={styles.rowTitle}>
              {rd.bankName}
            </Text>
            <Text style={styles.smallMuted}>
              {formatDisplayDate(rd.closureDate ?? rd.maturityDate)}
              {rd.closureDate ? ' closed' : ' maturity'}
            </Text>
          </View>
          <InvestmentStatusTag
            status={rd.isPaused && !rd.closureDate ? 'paused' : calc.status}
            colors={colors}
            styles={featureStyles}
          />
        </View>
        <View style={featureStyles.depositValueRow}>
          <View style={featureStyles.depositValueGroup}>
            <Text style={featureStyles.depositMetricLabel}>Portfolio value</Text>
            <Text style={featureStyles.depositValue}>
              {formatPaise(calc.portfolioValuePaise, hideAmounts)}
            </Text>
          </View>
          <View style={featureStyles.depositValueGroupRight}>
            <Text style={featureStyles.depositMetricLabel}>Interest accumulated</Text>
            <Text
              style={[
                featureStyles.interestValue,
                {
                  color:
                    calc.accumulatedInterestPaise > 0
                      ? colors.positive
                      : calc.accumulatedInterestPaise < 0
                        ? colors.danger
                        : colors.muted,
                },
              ]}
            >
              {formatPaise(calc.accumulatedInterestPaise, hideAmounts)}
            </Text>
          </View>
        </View>
        <View style={featureStyles.depositFooter}>
          <Text style={styles.smallMuted}>
            {formatPaise(rd.instalmentPaise, hideAmounts)} ·{' '}
            {recurringDepositFrequencyLabel(rd.instalmentFrequency)}
          </Text>
          <Text style={styles.smallMuted}>{rd.interestRate}%</Text>
        </View>
      </Pressable>
    );
  };
  const open = deposits.filter((rd) => ['active', 'upcoming'].includes(calcFor(rd).status));
  const done = deposits.filter((rd) => !open.includes(rd));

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
          <Text style={styles.pageTitle}>Recurring Deposits</Text>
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
            <View style={featureStyles.heroBadge}>
              <Text style={featureStyles.heroBadgeText}>{`${summary.activeCount} active`}</Text>
            </View>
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
              <Text style={featureStyles.summarySubLabel}>Accumulated interest</Text>
              <Text style={featureStyles.summarySubValue} numberOfLines={1} adjustsFontSizeToFit>
                {formatPaise(summary.interestPaise, hideAmounts)}
              </Text>
            </View>
          </View>
        </View>
        <RdPendingCard
          pending={pending}
          deposits={deposits}
          hideAmounts={hideAmounts}
          limit={3}
          colors={colors}
          styles={styles}
          featureStyles={featureStyles}
          onSeeAll={() => props.onSeeAllPending()}
          onAccept={props.onAcceptPending}
          onEdit={props.onEditPending}
          onSkip={props.onSkipPending}
        />
        <Card styles={styles}>
          <SectionHeading
            title={`Recurring Deposits (${summary.activeCount})`}
            actionLabel={deposits.length > 0 ? '＋ Add RD' : undefined}
            onAction={deposits.length > 0 ? () => openForm(null) : undefined}
            styles={styles}
          />
          {deposits.length === 0 ? (
            <View style={featureStyles.emptyState}>
              <View style={featureStyles.emptyIcon}>
                <MaterialCommunityIcons
                  name="calendar-sync-outline"
                  size={27}
                  color={colors.accent}
                />
              </View>
              <Text style={featureStyles.emptyTitle}>No recurring deposits added yet</Text>
              <Text style={featureStyles.emptyBody}>
                Track installments and estimated growth in one place.
              </Text>
              <Button
                label="Add Recurring Deposit"
                onPress={() => openForm(null)}
                styles={styles}
                colors={colors}
              />
            </View>
          ) : (
            <View>{open.map(card)}</View>
          )}
        </Card>
        {done.length > 0 ? (
          <Card styles={styles}>
            <SectionHeading title="Closed / Completed" styles={styles} />
            {done.map(card)}
          </Card>
        ) : null}
      </ScrollView>
      {form}
    </View>
  );
}
