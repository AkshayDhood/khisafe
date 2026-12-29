import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useState } from 'react';
import { Alert, Pressable, ScrollView, Switch, Text, View } from 'react-native';
import SettingRow from '../../../app/components/SettingRow/SettingRow';
import Button from '../../../shared/components/Button/Button';
import Card from '../../../shared/components/Card/Card';
import SectionHeading from '../../../shared/components/SectionHeading/SectionHeading';
import type { Palette } from '../../../shared/theme/makeStyles';
import { makeStyles } from '../../../shared/theme/makeStyles';
import type {
  MutualFund,
  MutualFundPendingEntry,
  MutualFundRecurringSchedule,
  MutualFundTransaction,
  MutualFundTransactionType,
  MutualFundValuation,
} from '../../../shared/types/domain';
import { formatDisplayDate } from '../../../shared/utils/dates';
import { formatPaise } from '../../../shared/utils/format';
import { calculateMutualFund, MF_CATEGORY_LABELS } from '../services/mutualFunds';
import { makeInvestmentStyles } from '../utils/investmentStyles';
import InvestmentStatusTag from './InvestmentStatusTag';
import MfInvestmentForm from './MfInvestmentForm';
import MfPendingCard from './MfPendingCard';
import MfValuationChart from './MfValuationChart';
import MfValuationForm from './MfValuationForm';

export default function MutualFundDetails({
  fund,
  schedule,
  transactions,
  pending,
  valuations,
  hideAmounts,
  globalNotificationsEnabled,
  colors,
  styles,
  featureStyles,
  onBack,
  onDelete,
  onClose,
  onTogglePause,
  onToggleNotifications,
  onAddInvestment,
  onUpdateValuation,
  onDeleteTransaction,
  onAcceptPending,
  onEditPending,
  onDeletePending,
  onSkipPending,
  onEdit,
}: {
  fund: MutualFund;
  schedule?: MutualFundRecurringSchedule | null;
  transactions: MutualFundTransaction[];
  pending: MutualFundPendingEntry[];
  valuations: MutualFundValuation[];
  hideAmounts: boolean;
  globalNotificationsEnabled: boolean;
  colors: Palette;
  styles: ReturnType<typeof makeStyles>;
  featureStyles: ReturnType<typeof makeInvestmentStyles>;
  onBack: () => void;
  onDelete: () => void;
  onClose: () => void;
  onTogglePause: () => void;
  onToggleNotifications: (enabled: boolean) => void;
  onAddInvestment: (input: {
    amountPaise: number;
    transactionDate: string;
    transactionType: MutualFundTransactionType;
    notes?: string | null;
  }) => Promise<void>;
  onUpdateValuation: (currentValuePaise: number, valuationDate: string) => Promise<void>;
  onDeleteTransaction: (id: string) => Promise<void>;
  onAcceptPending: (id: string) => Promise<void>;
  onEditPending: (
    id: string,
    input: { amountPaise: number; scheduledDate: string },
  ) => Promise<void>;
  onDeletePending?: (id: string) => Promise<void>;
  onSkipPending: (id: string) => Promise<void>;
  onEdit?: () => void;
}) {
  const [addOpen, setAddOpen] = useState(false);
  const [valuationOpen, setValuationOpen] = useState(false);

  const closed = fund.status === 'closed';
  const calculation = calculateMutualFund(fund, transactions);

  const sortedTransactions = [...transactions].sort(
    (a, b) =>
      b.transactionDate.localeCompare(a.transactionDate) || b.createdAt.localeCompare(a.createdAt),
  );

  const sortedValuations = [...valuations].sort(
    (a, b) =>
      b.valuationDate.localeCompare(a.valuationDate) || b.createdAt.localeCompare(a.createdAt),
  );

  const confirmDeleteTx = (tx: MutualFundTransaction) => {
    Alert.alert(
      'Delete transaction?',
      'This removes the recorded transaction and adjusts the total invested amount.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => {
            void onDeleteTransaction(tx.id).catch((cause: unknown) =>
              Alert.alert(
                'Could not delete transaction',
                cause instanceof Error ? cause.message : 'Please try again.',
              ),
            );
          },
        },
      ],
    );
  };

  const detail = (label: string, value: string, accent = false, danger = false, isTop = false) => (
    <View style={[featureStyles.detailValueItem, isTop && featureStyles.detailValueItemTop]}>
      <Text style={featureStyles.detailLabel}>{label}</Text>
      <Text
        style={[
          featureStyles.detailValueText,
          accent && { color: colors.accent },
          danger && { color: colors.danger },
        ]}
      >
        {value}
      </Text>
    </View>
  );

  const returnSign = calculation.returnsPaise > 0 ? '+' : '';

  return (
    <>
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <View style={styles.header}>
          <Pressable
            style={styles.headerIcon}
            accessibilityRole="button"
            accessibilityLabel="Back to mutual funds"
            onPress={onBack}
          >
            <MaterialCommunityIcons name="arrow-left" size={22} color={colors.text} />
          </Pressable>
          <Text style={styles.pageTitle}>Fund details</Text>
          <View style={featureStyles.headerActions}>
            {!closed && fund.status === 'active' && onEdit ? (
              <Pressable
                style={styles.headerIcon}
                accessibilityRole="button"
                accessibilityLabel="Edit mutual fund"
                onPress={onEdit}
              >
                <MaterialCommunityIcons name="pencil-outline" size={21} color={colors.accent} />
              </Pressable>
            ) : null}
            <Pressable
              style={styles.headerIcon}
              accessibilityRole="button"
              accessibilityLabel="Delete mutual fund"
              onPress={onDelete}
            >
              <MaterialCommunityIcons name="delete-outline" size={21} color={colors.danger} />
            </Pressable>
          </View>
        </View>

        <Card styles={styles}>
          <View style={featureStyles.detailBankRow}>
            <View style={[featureStyles.bankIcon, { backgroundColor: colors.positiveSoft }]}>
              <MaterialCommunityIcons name="chart-pie" size={24} color={colors.positive} />
            </View>
            <View style={featureStyles.flex}>
              <Text style={styles.sectionTitle}>{fund.name}</Text>
              <Text style={styles.smallMuted}>
                {MF_CATEGORY_LABELS[fund.category] ?? fund.category}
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

          <View style={featureStyles.detailValueBlock}>
            <Text style={featureStyles.detailValueLabel}>Current portfolio value</Text>
            <Text
              style={featureStyles.detailValue}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.75}
            >
              {formatPaise(fund.currentValuePaise, hideAmounts)}
            </Text>
          </View>

          <View style={featureStyles.detailsGrid}>
            {detail(
              'Total invested',
              formatPaise(calculation.totalInvestedPaise, hideAmounts),
              false,
              false,
              true,
            )}
            {detail(
              'Absolute returns',
              hideAmounts ? '••••' : `${returnSign}${formatPaise(calculation.returnsPaise, false)}`,
              calculation.returnsPaise > 0,
              calculation.returnsPaise < 0,
              true,
            )}
            {detail(
              'Return %',
              hideAmounts ? '••••' : `${returnSign}${calculation.returnPercentage.toFixed(2)}%`,
              calculation.returnsPaise > 0,
              calculation.returnsPaise < 0,
            )}
            {detail('Category', MF_CATEGORY_LABELS[fund.category] ?? fund.category)}
            {detail('Investment type', fund.investmentType === 'sip' ? 'SIP (Monthly)' : 'Lumpsum')}
            {detail('Start date', formatDisplayDate(fund.startDate))}
            {fund.valuationDate
              ? detail('Valuation date', formatDisplayDate(fund.valuationDate))
              : null}
            {fund.investmentType === 'sip' && schedule ? (
              <>
                {detail('Monthly SIP', formatPaise(schedule.amountPaise, hideAmounts))}
                {schedule.nextDueDate && !closed
                  ? detail('Next due date', formatDisplayDate(schedule.nextDueDate))
                  : null}
                {schedule.endDate
                  ? detail('SIP end date', formatDisplayDate(schedule.endDate))
                  : detail('SIP end date', 'Ongoing')}
              </>
            ) : null}
            {closed ? detail('Closure date', formatDisplayDate(fund.closureDate ?? '')) : null}
          </View>

          {fund.notes?.trim() ? (
            <View style={[featureStyles.detailValueItem, featureStyles.detailFullWidth]}>
              <Text style={featureStyles.detailLabel}>Notes</Text>
              <Text style={featureStyles.detailValueText}>{fund.notes.trim()}</Text>
            </View>
          ) : null}

          {!closed ? (
            <>
              {fund.investmentType === 'sip' && schedule ? (
                <SettingRow
                  label="SIP reminders"
                  detail={
                    globalNotificationsEnabled
                      ? 'Notify me when monthly SIP is due'
                      : 'Also enable notifications in Settings'
                  }
                  styles={styles}
                >
                  <Switch value={schedule.reminderEnabled} onValueChange={onToggleNotifications} />
                </SettingRow>
              ) : null}

              <View style={featureStyles.actionRow}>
                <View style={featureStyles.flex}>
                  <Button
                    label="＋ Add Investment"
                    onPress={() => setAddOpen(true)}
                    styles={styles}
                    colors={colors}
                  />
                </View>
                <View style={featureStyles.flex}>
                  <Button
                    label="Update Value"
                    secondary
                    onPress={() => setValuationOpen(true)}
                    styles={styles}
                    colors={colors}
                  />
                </View>
              </View>

              <View style={[featureStyles.actionRow, { marginTop: 8 }]}>
                {fund.investmentType === 'sip' ? (
                  <View style={featureStyles.flex}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={fund.status === 'paused' ? 'Resume SIP' : 'Pause SIP'}
                      onPress={onTogglePause}
                      style={[styles.button, styles.buttonSecondary]}
                    >
                      <View style={featureStyles.pauseButtonContent}>
                        <MaterialCommunityIcons
                          name={fund.status === 'paused' ? 'play' : 'pause'}
                          size={18}
                          color={colors.accent}
                        />
                        <Text style={[styles.buttonText, styles.buttonTextSecondary]}>
                          {fund.status === 'paused' ? 'Resume SIP' : 'Pause SIP'}
                        </Text>
                      </View>
                    </Pressable>
                  </View>
                ) : null}
                <View style={featureStyles.flex}>
                  <Button
                    label="Close MF"
                    secondary
                    onPress={onClose}
                    styles={styles}
                    colors={colors}
                  />
                </View>
              </View>
            </>
          ) : null}
        </Card>

        {!closed && pending.length > 0 ? (
          <MfPendingCard
            pending={pending}
            funds={[fund]}
            hideAmounts={hideAmounts}
            colors={colors}
            styles={styles}
            featureStyles={featureStyles}
            onAccept={onAcceptPending}
            onEdit={onEditPending}
            onDelete={onDeletePending ?? onSkipPending}
            onSkip={onDeletePending ?? onSkipPending}
          />
        ) : null}

        <Card styles={styles}>
          <SectionHeading title={`Transactions (${sortedTransactions.length})`} styles={styles} />
          {sortedTransactions.length === 0 ? (
            <Text style={styles.smallMuted}>No transactions recorded yet.</Text>
          ) : (
            sortedTransactions.map((tx, idx) => (
              <View
                key={tx.id}
                style={[featureStyles.depositCard, idx === 0 && { borderTopWidth: 0 }]}
              >
                <View style={styles.rowBetween}>
                  <View style={featureStyles.depositName}>
                    <Text style={styles.rowTitle}>{formatPaise(tx.amountPaise, hideAmounts)}</Text>
                    <Text style={styles.smallMuted}>
                      {formatDisplayDate(tx.transactionDate)} ·{' '}
                      {tx.transactionType === 'sip'
                        ? 'SIP'
                        : tx.transactionType === 'lumpsum'
                          ? 'Lumpsum'
                          : 'Manual'}
                      {tx.historicalInstallmentCount
                        ? ` (${tx.historicalInstallmentCount} historical)`
                        : ''}
                    </Text>
                    {tx.notes?.trim() ? (
                      <Text style={[styles.smallMuted, { fontStyle: 'italic', marginTop: 2 }]}>
                        {tx.notes.trim()}
                      </Text>
                    ) : null}
                  </View>
                  {!closed ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Delete transaction"
                      onPress={() => confirmDeleteTx(tx)}
                      style={styles.iconButton}
                    >
                      <MaterialCommunityIcons
                        name="trash-can-outline"
                        size={20}
                        color={colors.danger}
                      />
                    </Pressable>
                  ) : null}
                </View>
              </View>
            ))
          )}
        </Card>

        {sortedValuations.length > 0 ? (
          <Card styles={styles}>
            <SectionHeading title="Valuation History" styles={styles} />
            <MfValuationChart
              valuations={sortedValuations}
              hideAmounts={hideAmounts}
              colors={colors}
            />
            {sortedValuations.map((val, idx) => {
              const returnsPaise = val.currentValuePaise - val.totalInvestedPaise;
              const returnPct =
                val.totalInvestedPaise > 0 ? (returnsPaise / val.totalInvestedPaise) * 100 : 0;
              const sign = returnsPaise > 0 ? '+' : '';
              return (
                <View
                  key={val.id}
                  style={[featureStyles.depositCard, idx === 0 && { borderTopWidth: 0 }]}
                >
                  <View style={styles.rowBetween}>
                    <View style={featureStyles.depositName}>
                      <Text style={styles.rowTitle}>
                        {formatPaise(val.currentValuePaise, hideAmounts)}
                      </Text>
                      <Text style={styles.smallMuted}>
                        {formatDisplayDate(val.valuationDate)} · Invested:{' '}
                        {formatPaise(val.totalInvestedPaise, hideAmounts)}
                      </Text>
                    </View>
                    <Text
                      style={[
                        styles.rowTitle,
                        {
                          fontVariant: ['tabular-nums'],
                          color:
                            returnsPaise > 0
                              ? colors.positive
                              : returnsPaise < 0
                                ? colors.danger
                                : colors.muted,
                        },
                      ]}
                    >
                      {hideAmounts ? '••••' : `${sign}${returnPct.toFixed(1)}%`}
                    </Text>
                  </View>
                </View>
              );
            })}
          </Card>
        ) : null}
      </ScrollView>

      {addOpen ? (
        <MfInvestmentForm
          fund={fund}
          colors={colors}
          styles={styles}
          featureStyles={featureStyles}
          onClose={() => setAddOpen(false)}
          onSubmit={onAddInvestment}
        />
      ) : null}

      {valuationOpen ? (
        <MfValuationForm
          fund={fund}
          colors={colors}
          styles={styles}
          featureStyles={featureStyles}
          onClose={() => setValuationOpen(false)}
          onSave={(_, amount, date) => onUpdateValuation(amount, date)}
        />
      ) : null}
    </>
  );
}
