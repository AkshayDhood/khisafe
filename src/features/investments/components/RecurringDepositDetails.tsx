import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Alert, Pressable, ScrollView, Switch, Text, View } from 'react-native';
import SettingRow from '../../../app/components/SettingRow/SettingRow';
import Button from '../../../shared/components/Button/Button';
import Card from '../../../shared/components/Card/Card';
import SectionHeading from '../../../shared/components/SectionHeading/SectionHeading';
import type { Palette } from '../../../shared/theme/makeStyles';
import { makeStyles } from '../../../shared/theme/makeStyles';
import type {
  RecurringDeposit,
  RecurringDepositInstalmentInput,
  RecurringDepositPending,
  RecurringDepositTransaction,
} from '../../../shared/types/domain';
import { formatDisplayDate } from '../../../shared/utils/dates';
import { formatPaise } from '../../../shared/utils/format';
import {
  recurringDepositFrequencyLabel,
  type RecurringDepositCalculation,
} from '../services/recurringDeposits';
import { makeInvestmentStyles } from '../utils/investmentStyles';
import InvestmentStatusTag from './InvestmentStatusTag';
import RdPendingCard from './RdPendingCard';

export default function RecurringDepositDetails({
  deposit,
  calculation,
  transactions,
  pending,
  hideAmounts,
  globalNotificationsEnabled,
  colors,
  styles,
  featureStyles,
  onBack,
  onEdit,
  onDelete,
  onClose,
  onAddPremium,
  onTogglePause,
  onToggleNotifications,
  onDeleteTransaction,
  onSeeAllPending,
  onAcceptPending,
  onEditPending,
  onSkipPending,
}: {
  deposit: RecurringDeposit;
  calculation: RecurringDepositCalculation;
  transactions: RecurringDepositTransaction[];
  pending: RecurringDepositPending[];
  hideAmounts: boolean;
  globalNotificationsEnabled: boolean;
  colors: Palette;
  styles: ReturnType<typeof makeStyles>;
  featureStyles: ReturnType<typeof makeInvestmentStyles>;
  onBack: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onClose: () => void;
  onAddPremium: () => void;
  onTogglePause: () => void;
  onToggleNotifications: (enabled: boolean) => void;
  onDeleteTransaction: (id: string) => Promise<void>;
  onSeeAllPending: () => void;
  onAcceptPending: (id: string) => Promise<void>;
  onEditPending: (id: string, input: RecurringDepositInstalmentInput) => Promise<void>;
  onSkipPending: (id: string) => Promise<void>;
}) {
  const closed = deposit.closureDate != null;
  const sortedTransactions = [...transactions].sort((a, b) =>
    b.localDate.localeCompare(a.localDate),
  );
  const confirmDeleteTransaction = (tx: RecurringDepositTransaction) =>
    Alert.alert('Delete instalment?', 'This removes the recorded instalment.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          void onDeleteTransaction(tx.id).catch((cause: unknown) =>
            Alert.alert(
              'Could not delete instalment',
              cause instanceof Error ? cause.message : 'Please try again.',
            ),
          );
        },
      },
    ]);

  const detail = (label: string, value: string, accent = false, isTop = false) => (
    <View style={[featureStyles.detailValueItem, isTop && featureStyles.detailValueItemTop]}>
      <Text style={featureStyles.detailLabel}>{label}</Text>
      <Text style={[featureStyles.detailValueText, accent && { color: colors.accent }]}>
        {value}
      </Text>
    </View>
  );
  const tenure = [
    deposit.tenure.years ? `${deposit.tenure.years} yr` : '',
    deposit.tenure.months ? `${deposit.tenure.months} mo` : '',
    deposit.tenure.days ? `${deposit.tenure.days} d` : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
      <View style={styles.header}>
        <Pressable
          style={styles.headerIcon}
          accessibilityRole="button"
          accessibilityLabel="Back to recurring deposits"
          onPress={onBack}
        >
          <MaterialCommunityIcons name="arrow-left" size={22} color={colors.text} />
        </Pressable>
        <Text style={styles.pageTitle}>RD details</Text>
        <View style={featureStyles.headerActions}>
          {!closed ? (
            <Pressable
              style={styles.headerIcon}
              accessibilityRole="button"
              accessibilityLabel="Edit recurring deposit"
              onPress={onEdit}
            >
              <MaterialCommunityIcons name="pencil-outline" size={21} color={colors.accent} />
            </Pressable>
          ) : null}
          <Pressable
            style={styles.headerIcon}
            accessibilityRole="button"
            accessibilityLabel="Delete recurring deposit"
            onPress={onDelete}
          >
            <MaterialCommunityIcons name="delete-outline" size={21} color={colors.danger} />
          </Pressable>
        </View>
      </View>
      <Card styles={styles}>
        <View style={featureStyles.detailBankRow}>
          <View style={[featureStyles.bankIcon, { backgroundColor: colors.warningSoft }]}>
            <MaterialCommunityIcons name="calendar-sync-outline" size={24} color={colors.warning} />
          </View>
          <View style={featureStyles.flex}>
            <Text style={styles.sectionTitle}>{deposit.bankName}</Text>
            <Text style={styles.smallMuted}>Recurring deposit</Text>
          </View>
          <InvestmentStatusTag
            status={deposit.isPaused && !closed ? 'paused' : calculation.status}
            colors={colors}
            styles={featureStyles}
          />
        </View>
        <View style={featureStyles.detailValueBlock}>
          <Text style={featureStyles.detailValueLabel}>Portfolio value</Text>
          <Text
            style={featureStyles.detailValue}
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.75}
          >
            {formatPaise(calculation.portfolioValuePaise, hideAmounts)}
          </Text>
        </View>
        <View style={featureStyles.detailsGrid}>
          {detail(
            'Total principal',
            formatPaise(calculation.principalPaise, hideAmounts),
            false,
            true,
          )}
          {detail(
            'Interest accumulated',
            formatPaise(calculation.accumulatedInterestPaise, hideAmounts),
            true,
            true,
          )}
          {detail('Instalment', formatPaise(deposit.instalmentPaise, hideAmounts))}
          {detail('Frequency', recurringDepositFrequencyLabel(deposit.instalmentFrequency))}
          {detail('Annual interest rate', `${deposit.interestRate}%`)}
          {detail('Start date', formatDisplayDate(deposit.startDate))}
          {detail('Maturity date', formatDisplayDate(deposit.maturityDate))}
          {detail('Tenure', tenure || '—')}
          {detail('Instalments paid', String(calculation.instalmentCount))}
          {detail(
            'Remaining tenure',
            calculation.status === 'closed'
              ? 'Closed'
              : calculation.status === 'matured'
                ? 'Matured'
                : `${calculation.remainingDays} days`,
          )}
          {closed ? detail('Closure date', formatDisplayDate(deposit.closureDate ?? '')) : null}
        </View>
        {deposit.notes?.trim() ? (
          <View style={[featureStyles.detailValueItem, featureStyles.detailFullWidth]}>
            <Text style={featureStyles.detailLabel}>Notes</Text>
            <Text style={featureStyles.detailValueText}>{deposit.notes.trim()}</Text>
          </View>
        ) : null}
        {!closed ? (
          <>
            <SettingRow
              label="Instalment reminders"
              detail={
                globalNotificationsEnabled
                  ? 'Notify me when an instalment is due'
                  : 'Also enable notifications in Settings'
              }
              styles={styles}
            >
              <Switch value={deposit.notificationsEnabled} onValueChange={onToggleNotifications} />
            </SettingRow>
            <View style={featureStyles.actionRow}>
              <View style={featureStyles.flex}>
                <Button
                  label="Add Premium"
                  onPress={onAddPremium}
                  styles={styles}
                  colors={colors}
                  disabled={calculation.status === 'matured'}
                />
              </View>
              <View style={featureStyles.flex}>
                <Button
                  label="Close RD"
                  secondary
                  onPress={onClose}
                  styles={styles}
                  colors={colors}
                />
              </View>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={deposit.isPaused ? 'Resume RD' : 'Pause RD'}
              onPress={onTogglePause}
              style={[styles.button, styles.buttonSecondary]}
            >
              <View style={featureStyles.pauseButtonContent}>
                <MaterialCommunityIcons
                  name={deposit.isPaused ? 'play' : 'pause'}
                  size={18}
                  color={colors.accent}
                />
                <Text style={[styles.buttonText, styles.buttonTextSecondary]}>
                  {deposit.isPaused ? 'Resume RD' : 'Pause RD'}
                </Text>
              </View>
            </Pressable>
          </>
        ) : null}
        <View style={featureStyles.estimateNoteBox}>
          <MaterialCommunityIcons name="information-outline" size={16} color={colors.muted} />
          <Text style={[featureStyles.flex, featureStyles.estimateNote]}>
            Values are estimates. Actual bank calculations and payout dates may vary.
          </Text>
        </View>
      </Card>
      {!closed ? (
        <RdPendingCard
          pending={pending}
          deposits={[deposit]}
          hideAmounts={hideAmounts}
          limit={3}
          colors={colors}
          styles={styles}
          featureStyles={featureStyles}
          onSeeAll={onSeeAllPending}
          onAccept={onAcceptPending}
          onEdit={onEditPending}
          onSkip={onSkipPending}
        />
      ) : null}
      <Card styles={styles}>
        <SectionHeading title="Transactions" styles={styles} />
        {sortedTransactions.length === 0 ? (
          <Text style={styles.smallMuted}>No instalments recorded yet.</Text>
        ) : (
          sortedTransactions.map((tx, idx) => (
            <View
              key={tx.id}
              style={[
                featureStyles.depositCard,
                idx === 0 && featureStyles.depositCardFirst,
                { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
              ]}
            >
              <View style={featureStyles.flex}>
                <Text style={styles.rowTitle}>{formatDisplayDate(tx.localDate)}</Text>
              </View>
              <Text style={[styles.rowTitle, { fontVariant: ['tabular-nums'], marginRight: 8 }]}>
                {formatPaise(tx.amountPaise, hideAmounts)}
              </Text>
              <Pressable
                style={styles.iconButton}
                accessibilityRole="button"
                accessibilityLabel="Delete instalment"
                onPress={() => confirmDeleteTransaction(tx)}
              >
                <MaterialCommunityIcons name="delete-outline" size={20} color={colors.danger} />
              </Pressable>
            </View>
          ))
        )}
      </Card>
    </ScrollView>
  );
}
