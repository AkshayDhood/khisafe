import { useRef, useState } from 'react';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type ScrollViewInstance,
} from 'react-native';
import EmptyState from '../../../shared/components/EmptyState/EmptyState';
import ProgressBar from '../../../shared/components/Charts/ProgressBar';
import MoneyAmount from '../../../shared/components/MoneyAmount/MoneyAmount';
import type { Palette, makeStyles } from '../../../shared/theme/makeStyles';
import type {
  Account,
  Loan,
  LoanActivity,
  LoanEmiEntry,
  LoanEmiSchedule,
  LoanRepayment,
} from '../../../shared/types/domain';
import { formatDisplayDate } from '../../../shared/utils/dates';
import { formatPaise } from '../../../shared/utils/format';
import { loanOutstanding, repaymentsWithRemainingBalance } from '../../home/services/accounting';
import {
  buildLoanEmiSummary,
  buildLoanTimeline,
  formatLoanDuration,
  getLoanRepaymentProgress,
  resolveLoanStatus,
  type LoanEmiScheduleItemView,
  type LoanTimelineEventKind,
} from '../services/loanPresentation';
import { LoanActionSheet, type LoanSheetAction } from './LoanActionSheet';
import { LoanDirectionBadge, LoanStatusBadge } from './LoanStatusBadge';

export function LoanDetailsView({
  loan,
  repayments,
  activities,
  emiSchedule,
  emiEntries,
  accountMap,
  currentDate,
  hideAmounts,
  loading,
  styles,
  colors,
  onBack,
  onRecordRepayment,
  onAddAmount,
  onEditLoan,
  onReopenLoan,
  onDeleteRepayment,
  onDeleteLoan,
}: {
  loan: Loan | undefined;
  repayments: LoanRepayment[];
  activities: LoanActivity[];
  emiSchedule: LoanEmiSchedule | null;
  emiEntries: LoanEmiEntry[];
  accountMap: ReadonlyMap<string, Account>;
  currentDate: string;
  hideAmounts: boolean;
  loading: boolean;
  styles: ReturnType<typeof makeStyles>;
  colors: Palette;
  onBack: () => void;
  onRecordRepayment: (loan: Loan, defaultEmiEntryId?: string) => void;
  onAddAmount: (loan: Loan) => void;
  onEditLoan: (loan: Loan) => void;
  onReopenLoan: (loan: Loan) => void;
  onDeleteRepayment: (repaymentId: string) => void;
  onDeleteLoan: (loan: Loan) => void;
}) {
  const scrollRef = useRef<ScrollViewInstance>(null);
  const emiSectionYRef = useRef<number>(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const [showFullEmiSchedule, setShowFullEmiSchedule] = useState(false);
  const [showAllRepayments, setShowAllRepayments] = useState(false);

  if (!loan) {
    return (
      <View style={styles.flex}>
        <View style={detailStyles.headerBar}>
          <Pressable
            style={styles.headerIcon}
            onPress={onBack}
            accessibilityRole="button"
            accessibilityLabel="Back"
          >
            <MaterialCommunityIcons name="arrow-left" size={22} color={colors.text} />
          </Pressable>
          <Text style={[detailStyles.headerTitle, { color: colors.text }]} numberOfLines={1}>
            Loan Details
          </Text>
          <View style={styles.headerIconSpacer} />
        </View>
        <View style={[detailStyles.centeredFallback]}>
          {loading ? (
            <Text style={[detailStyles.mutedCopy, { color: colors.muted }]}>
              Loading loan details...
            </Text>
          ) : (
            <EmptyState
              title="Loan not found"
              body="This loan may have been deleted or is no longer available."
            />
          )}
        </View>
      </View>
    );
  }

  const loanRepayments = repayments.filter((item) => item.loanId === loan.id);
  const loanActivities = activities.filter((item) => item.loanId === loan.id);
  const loanEmiEntries = emiEntries.filter((item) => item.loanId === loan.id);
  const outstandingPaise = Math.max(0, loanOutstanding(loan, loanRepayments));
  const repaidPaise = loanRepayments.reduce((sum, item) => sum + item.amountPaise, 0);
  const status = resolveLoanStatus(
    loan,
    outstandingPaise,
    loanEmiEntries,
    loanRepayments,
    currentDate,
  );
  const isSettled = status === 'settled';
  const isOverdue = status === 'overdue';
  const isBorrowed = loan.direction === 'borrowed';
  const progress = getLoanRepaymentProgress(loan.principalPaise, repaidPaise, isSettled);
  const emiSummary = buildLoanEmiSummary(
    loan,
    outstandingPaise,
    emiSchedule,
    loanEmiEntries,
    loanRepayments,
    currentDate,
  );
  const hasEmi = emiSummary !== null;
  const repaymentsSorted = repaymentsWithRemainingBalance(loan, loanRepayments);
  const visibleRepayments = showAllRepayments ? repaymentsSorted : repaymentsSorted.slice(0, 5);
  const timelineEvents = buildLoanTimeline(loan, loanRepayments, loanActivities, accountMap);
  const durationLabel = formatLoanDuration(loan.localDate, loan.dueDate);
  const accountName = accountMap.get(loan.accountId)?.name ?? null;

  const progressFill = isSettled
    ? colors.positive
    : isOverdue
      ? colors.danger
      : isBorrowed
        ? colors.accent
        : colors.positive;

  const heroSubtitle = isSettled
    ? isBorrowed
      ? 'You have fully repaid this loan'
      : 'This loan has been fully repaid to you'
    : isBorrowed
      ? 'Still owed by you'
      : 'Still receivable by you';

  const menuActions: LoanSheetAction[] = [
    {
      key: 'edit',
      label: 'Edit loan',
      subtitle: 'Update name, amount, dates, or EMI settings',
      icon: 'pencil-outline',
      onPress: () => onEditLoan(loan),
    },
    ...(isSettled
      ? [
          {
            key: 'reopen',
            label: 'Reopen loan',
            subtitle: 'Mark this loan as active again',
            icon: 'restore' as const,
            onPress: () => onReopenLoan(loan),
          },
        ]
      : []),
    {
      key: 'delete',
      label: 'Delete loan',
      subtitle: 'Only available when no repayment or EMI history exists',
      icon: 'delete-outline',
      destructive: true,
      onPress: () => onDeleteLoan(loan),
    },
  ];

  const infoRows: { label: string; value: string }[] = [
    { label: 'Original principal', value: formatPaise(loan.principalPaise, hideAmounts) },
    { label: 'Start date', value: formatDisplayDate(loan.localDate) },
    ...(loan.dueDate
      ? [{ label: 'Due / maturity date', value: formatDisplayDate(loan.dueDate) }]
      : []),
    ...(durationLabel ? [{ label: 'Loan duration', value: durationLabel }] : []),
    ...(hasEmi ? [{ label: 'Payment frequency', value: 'Monthly EMI' }] : []),
    {
      label: isBorrowed ? 'Lender / Institution' : 'Borrower / Recipient',
      value: loan.personName,
    },
    ...(accountName ? [{ label: 'Account', value: accountName }] : []),
    ...(loan.notes?.trim() ? [{ label: 'Notes', value: loan.notes.trim() }] : []),
  ];

  const scrollToEmi = () => {
    setShowFullEmiSchedule(true);
    if (emiSectionYRef.current > 0) {
      scrollRef.current?.scrollTo({ y: Math.max(0, emiSectionYRef.current - 12), animated: true });
    }
  };

  const timelineVisual = (kind: LoanTimelineEventKind) => {
    switch (kind) {
      case 'created':
        return {
          icon: 'file-document-plus-outline' as const,
          bg: colors.accentSoft,
          fg: colors.accent,
        };
      case 'additional_amount':
        return {
          icon: 'plus-circle-outline' as const,
          bg: colors.warningSoft,
          fg: colors.warning,
        };
      case 'emi_payment':
        return {
          icon: 'calendar-check-outline' as const,
          bg: colors.positiveSoft,
          fg: colors.positive,
        };
      case 'repayment':
        return {
          icon: 'cash-check' as const,
          bg: colors.positiveSoft,
          fg: colors.positive,
        };
      case 'settled':
        return {
          icon: 'check-decagram-outline' as const,
          bg: colors.positiveSoft,
          fg: colors.positive,
        };
    }
  };

  const allEmiItems: LoanEmiScheduleItemView[] = emiSummary
    ? [...emiSummary.entries, ...emiSummary.upcomingProjected]
    : [];
  const visibleEmiItems = showFullEmiSchedule ? allEmiItems : allEmiItems.slice(0, 4);

  return (
    <View style={styles.flex}>
      {/* A. Loan Header */}
      <View style={detailStyles.headerBar}>
        <Pressable
          style={styles.headerIcon}
          onPress={onBack}
          accessibilityRole="button"
          accessibilityLabel="Back"
        >
          <MaterialCommunityIcons name="arrow-left" size={22} color={colors.text} />
        </Pressable>
        <View style={detailStyles.headerCenter}>
          <Text style={[detailStyles.headerTitle, { color: colors.text }]} numberOfLines={1}>
            {loan.personName}
          </Text>
          <Text style={[detailStyles.headerSubtitle, { color: colors.muted }]} numberOfLines={1}>
            {isBorrowed ? `Loan from ${loan.personName}` : `Lent to ${loan.personName}`} ·{' '}
            {formatDisplayDate(loan.localDate)}
          </Text>
        </View>
        <Pressable
          style={styles.headerIcon}
          onPress={() => setMenuOpen(true)}
          accessibilityRole="button"
          accessibilityLabel="Loan options"
        >
          <MaterialCommunityIcons name="dots-vertical" size={21} color={colors.text} />
        </Pressable>
      </View>

      <ScrollView
        ref={scrollRef}
        contentContainerStyle={detailStyles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        {/* Header Badges */}
        <View style={detailStyles.badgesRow}>
          <LoanDirectionBadge
            direction={loan.direction === 'lent' ? 'lent' : 'borrowed'}
            colors={colors}
          />
          <LoanStatusBadge status={status} colors={colors} />
          {hasEmi ? (
            <View style={[detailStyles.emiChip, { backgroundColor: colors.surfaceAlt }]}>
              <MaterialCommunityIcons name="calendar-sync-outline" size={12} color={colors.muted} />
              <Text style={[detailStyles.emiChipText, { color: colors.muted }]}>Monthly EMI</Text>
            </View>
          ) : null}
        </View>

        {/* B. Outstanding Balance Card */}
        <View
          style={[
            detailStyles.heroCard,
            {
              backgroundColor: colors.surface,
              borderColor: isOverdue ? colors.dangerSoft : colors.border,
            },
          ]}
        >
          <Text style={[detailStyles.heroEyebrow, { color: colors.muted }]}>
            {isSettled ? 'BALANCE CLEARED' : 'OUTSTANDING BALANCE'}
          </Text>
          <MoneyAmount
            amountPaise={outstandingPaise}
            hideAmounts={hideAmounts}
            align="start"
            style={[
              detailStyles.heroAmount,
              {
                color: isSettled ? colors.positive : isOverdue ? colors.danger : colors.text,
              },
            ]}
          />
          <Text style={[detailStyles.heroHint, { color: colors.muted }]}>{heroSubtitle}</Text>

          <View style={detailStyles.heroProgressWrap}>
            <ProgressBar
              ratio={progress.ratio}
              trackColor={colors.surfaceAlt}
              fillColor={progressFill}
              height={8}
            />
            <View style={detailStyles.heroProgressMeta}>
              <Text style={[detailStyles.progressLabel, { color: colors.text }]}>
                {progress.percent}% repaid
              </Text>
              <Text style={[detailStyles.progressMuted, { color: colors.muted }]}>
                {loan.dueDate && !isSettled
                  ? `Due ${formatDisplayDate(loan.dueDate)}`
                  : isSettled
                    ? 'Settled'
                    : 'No due date'}
              </Text>
            </View>
          </View>

          <View style={[detailStyles.heroDivider, { backgroundColor: colors.border }]} />

          <View style={detailStyles.heroStatsRow}>
            <View style={detailStyles.heroStat}>
              <Text style={[detailStyles.heroStatLabel, { color: colors.muted }]}>
                Original principal
              </Text>
              <MoneyAmount
                amountPaise={loan.principalPaise}
                hideAmounts={hideAmounts}
                align="start"
                style={[detailStyles.heroStatValue, { color: colors.text }]}
              />
            </View>
            <View style={[detailStyles.verticalDivider, { backgroundColor: colors.border }]} />
            <View style={[detailStyles.heroStat, { alignItems: 'flex-end' }]}>
              <Text style={[detailStyles.heroStatLabel, { color: colors.muted }]}>
                Amount repaid
              </Text>
              <MoneyAmount
                amountPaise={repaidPaise}
                hideAmounts={hideAmounts}
                align="end"
                style={[detailStyles.heroStatValue, { color: colors.positive }]}
              />
            </View>
          </View>
        </View>

        {/* C. Quick Actions */}
        <View style={detailStyles.actionsSection}>
          {!isSettled ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                isBorrowed ? 'Record repayment paid' : 'Record repayment received'
              }
              onPress={() => onRecordRepayment(loan)}
              style={({ pressed }) => [
                detailStyles.primaryAction,
                { backgroundColor: colors.accentFill },
                pressed && { opacity: 0.88, transform: [{ scale: 0.99 }] },
              ]}
            >
              <MaterialCommunityIcons
                name={isBorrowed ? 'arrow-top-right' : 'arrow-bottom-left'}
                size={19}
                color={colors.onAccent}
              />
              <Text style={[detailStyles.primaryActionText, { color: colors.onAccent }]}>
                {isBorrowed ? 'Record Repayment (Pay Back)' : 'Record Repayment (Received)'}
              </Text>
            </Pressable>
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Reopen loan"
              onPress={() => onReopenLoan(loan)}
              style={({ pressed }) => [
                detailStyles.primaryAction,
                {
                  backgroundColor: colors.surface,
                  borderWidth: 1,
                  borderColor: colors.border,
                },
                pressed && { opacity: 0.85 },
              ]}
            >
              <MaterialCommunityIcons name="restore" size={19} color={colors.accent} />
              <Text style={[detailStyles.primaryActionText, { color: colors.accent }]}>
                Reopen Loan
              </Text>
            </Pressable>
          )}

          <View style={detailStyles.secondaryActionsRow}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Add amount"
              onPress={() => onAddAmount(loan)}
              style={({ pressed }) => [
                detailStyles.secondaryAction,
                { backgroundColor: colors.surface, borderColor: colors.border },
                pressed && { backgroundColor: colors.surfaceAlt },
              ]}
            >
              <MaterialCommunityIcons name="plus-circle-outline" size={19} color={colors.accent} />
              <Text
                style={[detailStyles.secondaryActionText, { color: colors.text }]}
                numberOfLines={1}
              >
                Add Amount
              </Text>
            </Pressable>

            {hasEmi ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="View EMI schedule"
                onPress={scrollToEmi}
                style={({ pressed }) => [
                  detailStyles.secondaryAction,
                  { backgroundColor: colors.surface, borderColor: colors.border },
                  pressed && { backgroundColor: colors.surfaceAlt },
                ]}
              >
                <MaterialCommunityIcons
                  name="calendar-clock-outline"
                  size={19}
                  color={colors.accent}
                />
                <Text
                  style={[detailStyles.secondaryActionText, { color: colors.text }]}
                  numberOfLines={1}
                >
                  EMI Schedule
                </Text>
              </Pressable>
            ) : null}

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Edit loan"
              onPress={() => onEditLoan(loan)}
              style={({ pressed }) => [
                detailStyles.secondaryAction,
                { backgroundColor: colors.surface, borderColor: colors.border },
                pressed && { backgroundColor: colors.surfaceAlt },
              ]}
            >
              <MaterialCommunityIcons name="pencil-outline" size={19} color={colors.accent} />
              <Text
                style={[detailStyles.secondaryActionText, { color: colors.text }]}
                numberOfLines={1}
              >
                Edit Loan
              </Text>
            </Pressable>
          </View>
        </View>

        {/* D. Loan Information */}
        <View
          style={[
            detailStyles.sectionCard,
            { backgroundColor: colors.surface, borderColor: colors.border },
          ]}
        >
          <Text style={[detailStyles.sectionTitle, { color: colors.text }]}>Loan information</Text>
          <View style={detailStyles.infoList}>
            {infoRows.map((row, index) => (
              <View
                key={row.label}
                style={[
                  detailStyles.infoRow,
                  index > 0 && { borderTopWidth: 1, borderTopColor: colors.border },
                ]}
              >
                <Text style={[detailStyles.infoLabel, { color: colors.muted }]}>{row.label}</Text>
                <Text style={[detailStyles.infoValue, { color: colors.text }]} selectable>
                  {row.value}
                </Text>
              </View>
            ))}
          </View>
        </View>

        {/* E. EMI Schedule (only when EMI exists) */}
        {emiSummary ? (
          <View
            onLayout={(event) => {
              emiSectionYRef.current = event.nativeEvent.layout.y;
            }}
            style={[
              detailStyles.sectionCard,
              { backgroundColor: colors.surface, borderColor: colors.border },
            ]}
          >
            <View style={detailStyles.sectionHeaderRow}>
              <Text style={[detailStyles.sectionTitle, { color: colors.text }]}>EMI schedule</Text>
              {emiSummary.schedule ? (
                <Text style={[detailStyles.sectionMeta, { color: colors.muted }]}>
                  Monthly · {emiSummary.schedule.isActive ? 'Active' : 'Inactive'}
                </Text>
              ) : null}
            </View>

            <View style={detailStyles.emiStatsGrid}>
              <View style={[detailStyles.emiStatTile, { backgroundColor: colors.surfaceAlt }]}>
                <Text style={[detailStyles.emiStatLabel, { color: colors.muted }]}>EMI amount</Text>
                <MoneyAmount
                  amountPaise={emiSummary.effectiveEmiAmountPaise}
                  hideAmounts={hideAmounts}
                  align="start"
                  style={[detailStyles.emiStatValue, { color: colors.text }]}
                />
              </View>
              <View style={[detailStyles.emiStatTile, { backgroundColor: colors.surfaceAlt }]}>
                <Text style={[detailStyles.emiStatLabel, { color: colors.muted }]}>Next due</Text>
                <Text style={[detailStyles.emiStatValue, { color: colors.text }]} numberOfLines={1}>
                  {emiSummary.nextDueDate ? formatDisplayDate(emiSummary.nextDueDate) : '—'}
                </Text>
              </View>
            </View>

            <View style={detailStyles.emiCountsRow}>
              <Text
                style={[
                  detailStyles.emiCountPill,
                  { color: colors.positive, backgroundColor: colors.positiveSoft },
                ]}
              >
                {emiSummary.paidCount} paid
              </Text>
              <Text
                style={[
                  detailStyles.emiCountPill,
                  { color: colors.accent, backgroundColor: colors.accentSoft },
                ]}
              >
                {emiSummary.pendingCount} remaining
              </Text>
              {emiSummary.overdueCount > 0 ? (
                <Text
                  style={[
                    detailStyles.emiCountPill,
                    { color: colors.danger, backgroundColor: colors.dangerSoft },
                  ]}
                >
                  {emiSummary.overdueCount} overdue
                </Text>
              ) : null}
            </View>

            {emiSummary.schedule ? (
              <Text style={[detailStyles.reminderNote, { color: colors.muted }]}>
                Due-date reminder: {emiSummary.schedule.onDayNotification ? 'On' : 'Off'} · Advance:{' '}
                {emiSummary.schedule.advanceNotification
                  ? `${emiSummary.schedule.advanceDays} day${emiSummary.schedule.advanceDays === 1 ? '' : 's'} before`
                  : 'Off'}
              </Text>
            ) : null}

            {allEmiItems.length > 0 ? (
              <View style={detailStyles.listWrap}>
                {visibleEmiItems.map((entry, index) => {
                  const statusStyle =
                    entry.status === 'paid'
                      ? { bg: colors.positiveSoft, fg: colors.positive, label: 'Paid' }
                      : entry.status === 'overdue'
                        ? { bg: colors.dangerSoft, fg: colors.danger, label: 'Overdue' }
                        : { bg: colors.surfaceAlt, fg: colors.muted, label: 'Upcoming' };

                  return (
                    <View
                      key={entry.id}
                      style={[
                        detailStyles.emiRow,
                        index > 0 && { borderTopWidth: 1, borderTopColor: colors.border },
                      ]}
                    >
                      <View style={detailStyles.emiRowLeft}>
                        <Text style={[detailStyles.emiRowDate, { color: colors.text }]}>
                          {formatDisplayDate(entry.scheduledDate)}
                        </Text>
                        <Text style={[detailStyles.emiRowSub, { color: colors.muted }]}>
                          {entry.isConsolidated
                            ? `Consolidated (${entry.instalmentCount} instalments)`
                            : entry.isProjected
                              ? 'Scheduled instalment'
                              : entry.paidPaise > 0 && entry.remainingPaise > 0
                                ? `Paid ${formatPaise(entry.paidPaise, hideAmounts)} · Left ${formatPaise(entry.remainingPaise, hideAmounts)}`
                                : 'Monthly instalment'}
                        </Text>
                      </View>
                      <View style={detailStyles.emiRowRight}>
                        <MoneyAmount
                          amountPaise={entry.amountPaise}
                          hideAmounts={hideAmounts}
                          align="end"
                          style={[detailStyles.emiRowAmount, { color: colors.text }]}
                        />
                        <View style={detailStyles.emiRowBadges}>
                          <Text
                            style={[
                              detailStyles.emiStatusTag,
                              { backgroundColor: statusStyle.bg, color: statusStyle.fg },
                            ]}
                          >
                            {statusStyle.label}
                          </Text>
                          {!entry.isProjected && entry.status !== 'paid' && !isSettled ? (
                            <Pressable
                              accessibilityRole="button"
                              accessibilityLabel={`Pay EMI due ${formatDisplayDate(entry.scheduledDate)}`}
                              onPress={() => onRecordRepayment(loan, entry.id)}
                              style={({ pressed }) => [
                                detailStyles.payEmiChip,
                                { backgroundColor: colors.accentSoft },
                                pressed && { opacity: 0.75 },
                              ]}
                            >
                              <Text style={[detailStyles.payEmiText, { color: colors.accent }]}>
                                Pay
                              </Text>
                            </Pressable>
                          ) : null}
                        </View>
                      </View>
                    </View>
                  );
                })}
                {allEmiItems.length > 4 ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => setShowFullEmiSchedule((current) => !current)}
                    style={[detailStyles.expandButton, { borderTopColor: colors.border }]}
                  >
                    <Text style={[detailStyles.expandText, { color: colors.accent }]}>
                      {showFullEmiSchedule
                        ? 'Show fewer instalments'
                        : `View full schedule (${allEmiItems.length} instalments)`}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            ) : (
              <Text style={[detailStyles.reminderNote, { color: colors.muted }]}>
                No instalments have been generated yet.
              </Text>
            )}
          </View>
        ) : null}

        {/* F. Repayment History */}
        <View
          style={[
            detailStyles.sectionCard,
            { backgroundColor: colors.surface, borderColor: colors.border },
          ]}
        >
          <View style={detailStyles.sectionHeaderRow}>
            <Text style={[detailStyles.sectionTitle, { color: colors.text }]}>
              Repayment history
            </Text>
            {repaymentsSorted.length > 0 ? (
              <Text style={[detailStyles.sectionMeta, { color: colors.muted }]}>
                {repaymentsSorted.length} {repaymentsSorted.length === 1 ? 'entry' : 'entries'}
              </Text>
            ) : null}
          </View>

          {repaymentsSorted.length === 0 ? (
            <View style={detailStyles.inlineEmpty}>
              <View style={[detailStyles.inlineEmptyIcon, { backgroundColor: colors.surfaceAlt }]}>
                <MaterialCommunityIcons name="cash-clock" size={22} color={colors.muted} />
              </View>
              <Text style={[detailStyles.inlineEmptyTitle, { color: colors.text }]}>
                No repayments yet
              </Text>
              <Text style={[detailStyles.inlineEmptyBody, { color: colors.muted }]}>
                {isBorrowed
                  ? 'Repayments you make will appear here with your updated balance.'
                  : 'Repayments received will appear here with the updated balance.'}
              </Text>
            </View>
          ) : (
            <View style={detailStyles.listWrap}>
              {visibleRepayments.map((repayment, index) => {
                const repaymentAccount = repayment.accountId
                  ? accountMap.get(repayment.accountId)?.name
                  : null;
                return (
                  <View
                    key={repayment.id}
                    style={[
                      detailStyles.repaymentRow,
                      index > 0 && { borderTopWidth: 1, borderTopColor: colors.border },
                    ]}
                  >
                    <View style={detailStyles.repaymentCopy}>
                      <View style={detailStyles.repaymentTopLine}>
                        <Text style={[detailStyles.repaymentDate, { color: colors.text }]}>
                          {formatDisplayDate(repayment.localDate)}
                        </Text>
                        <Text
                          style={[
                            detailStyles.repaymentTypeTag,
                            {
                              backgroundColor: repayment.emiEntryId
                                ? colors.accentSoft
                                : colors.surfaceAlt,
                              color: repayment.emiEntryId ? colors.accent : colors.muted,
                            },
                          ]}
                        >
                          {repayment.emiEntryId ? 'EMI' : 'Repayment'}
                        </Text>
                      </View>
                      {repaymentAccount ? (
                        <Text style={[detailStyles.repaymentMeta, { color: colors.muted }]}>
                          {repaymentAccount}
                        </Text>
                      ) : null}
                      {repayment.note?.trim() ? (
                        <Text style={[detailStyles.repaymentMeta, { color: colors.muted }]}>
                          {repayment.note.trim()}
                        </Text>
                      ) : null}
                      <Text style={[detailStyles.repaymentBalance, { color: colors.muted }]}>
                        Balance after: {formatPaise(repayment.remainingBalancePaise, hideAmounts)}
                      </Text>
                    </View>
                    <View style={detailStyles.repaymentRight}>
                      <MoneyAmount
                        amountPaise={repayment.amountPaise}
                        hideAmounts={hideAmounts}
                        align="end"
                        style={[detailStyles.repaymentAmount, { color: colors.positive }]}
                      />
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Delete repayment"
                        hitSlop={8}
                        onPress={() => onDeleteRepayment(repayment.id)}
                        style={({ pressed }) => [
                          detailStyles.deleteRepaymentBtn,
                          pressed && { backgroundColor: colors.dangerSoft },
                        ]}
                      >
                        <MaterialCommunityIcons
                          name="delete-outline"
                          size={18}
                          color={colors.danger}
                        />
                      </Pressable>
                    </View>
                  </View>
                );
              })}
              {repaymentsSorted.length > 5 ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setShowAllRepayments((current) => !current)}
                  style={[detailStyles.expandButton, { borderTopColor: colors.border }]}
                >
                  <Text style={[detailStyles.expandText, { color: colors.accent }]}>
                    {showAllRepayments
                      ? 'Show fewer repayments'
                      : `View all ${repaymentsSorted.length} repayments`}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          )}
        </View>

        {/* G. Loan Activity Timeline */}
        <View
          style={[
            detailStyles.sectionCard,
            { backgroundColor: colors.surface, borderColor: colors.border },
          ]}
        >
          <Text style={[detailStyles.sectionTitle, { color: colors.text }]}>Activity timeline</Text>
          <View style={detailStyles.timelineList}>
            {timelineEvents.map((event, index) => {
              const visual = timelineVisual(event.kind);
              const isLast = index === timelineEvents.length - 1;
              return (
                <View key={event.id} style={detailStyles.timelineRow}>
                  <View style={detailStyles.timelineRail}>
                    <View style={[detailStyles.timelineIcon, { backgroundColor: visual.bg }]}>
                      <MaterialCommunityIcons name={visual.icon} size={15} color={visual.fg} />
                    </View>
                    {!isLast ? (
                      <View
                        style={[detailStyles.timelineLine, { backgroundColor: colors.border }]}
                      />
                    ) : null}
                  </View>
                  <View style={[detailStyles.timelineBody, !isLast && { paddingBottom: 16 }]}>
                    <View style={detailStyles.timelineHeader}>
                      <Text style={[detailStyles.timelineTitle, { color: colors.text }]}>
                        {event.title}
                      </Text>
                      {event.amountPaise !== null ? (
                        <MoneyAmount
                          amountPaise={event.amountPaise}
                          hideAmounts={hideAmounts}
                          align="end"
                          style={[detailStyles.timelineAmount, { color: colors.text }]}
                        />
                      ) : null}
                    </View>
                    <Text style={[detailStyles.timelineDate, { color: colors.muted }]}>
                      {formatDisplayDate(event.localDate)}
                      {event.subtitle ? ` · ${event.subtitle}` : ''}
                    </Text>
                  </View>
                </View>
              );
            })}
          </View>
        </View>
      </ScrollView>

      <LoanActionSheet
        visible={menuOpen}
        title={loan.personName}
        subtitle={`${isBorrowed ? 'Borrowed' : 'Lent'} · ${formatPaise(outstandingPaise, hideAmounts)} outstanding`}
        actions={menuActions}
        colors={colors}
        onClose={() => setMenuOpen(false)}
      />
    </View>
  );
}

const detailStyles = StyleSheet.create({
  headerBar: {
    minHeight: 62,
    paddingHorizontal: 18,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  headerCenter: {
    flex: 1,
    alignItems: 'center',
    gap: 1,
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: '800',
    letterSpacing: -0.3,
  },
  headerSubtitle: {
    fontSize: 12,
  },
  centeredFallback: {
    flex: 1,
    justifyContent: 'center',
    padding: 24,
  },
  mutedCopy: {
    textAlign: 'center',
    fontSize: 14,
  },
  scrollContent: {
    paddingHorizontal: 18,
    paddingTop: 4,
    paddingBottom: 34,
    gap: 14,
  },
  badgesRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  emiChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
  },
  emiChipText: {
    fontSize: 11,
    fontWeight: '700',
  },
  heroCard: {
    borderRadius: 22,
    borderWidth: 1,
    padding: 18,
    gap: 6,
  },
  heroEyebrow: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1.3,
  },
  heroAmount: {
    fontSize: 34,
    fontWeight: '800',
    letterSpacing: -0.8,
  },
  heroHint: {
    fontSize: 13,
  },
  heroProgressWrap: {
    marginTop: 10,
    gap: 7,
  },
  heroProgressMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  progressLabel: {
    fontSize: 12,
    fontWeight: '700',
  },
  progressMuted: {
    fontSize: 12,
  },
  heroDivider: {
    height: 1,
    marginVertical: 10,
  },
  heroStatsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  heroStat: {
    flex: 1,
    gap: 2,
  },
  heroStatLabel: {
    fontSize: 11,
    fontWeight: '600',
  },
  heroStatValue: {
    fontSize: 17,
    fontWeight: '800',
  },
  verticalDivider: {
    width: 1,
    height: 32,
  },
  actionsSection: {
    gap: 10,
  },
  primaryAction: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 15,
    paddingVertical: 14,
    paddingHorizontal: 16,
  },
  primaryActionText: {
    fontSize: 15,
    fontWeight: '800',
  },
  secondaryActionsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  secondaryAction: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderRadius: 13,
    borderWidth: 1,
    paddingVertical: 11,
    paddingHorizontal: 8,
  },
  secondaryActionText: {
    fontSize: 13,
    fontWeight: '700',
  },
  sectionCard: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 16,
    gap: 12,
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: '800',
    letterSpacing: -0.2,
  },
  sectionMeta: {
    fontSize: 12,
    fontWeight: '600',
  },
  infoList: {
    gap: 0,
  },
  infoRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 16,
    paddingVertical: 10,
  },
  infoLabel: {
    fontSize: 13,
    flexShrink: 0,
  },
  infoValue: {
    fontSize: 13,
    fontWeight: '700',
    textAlign: 'right',
    flex: 1,
  },
  emiStatsGrid: {
    flexDirection: 'row',
    gap: 10,
  },
  emiStatTile: {
    flex: 1,
    borderRadius: 12,
    padding: 11,
    gap: 3,
  },
  emiStatLabel: {
    fontSize: 11,
    fontWeight: '600',
  },
  emiStatValue: {
    fontSize: 15,
    fontWeight: '800',
  },
  emiCountsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  emiCountPill: {
    fontSize: 11,
    fontWeight: '700',
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    overflow: 'hidden',
  },
  reminderNote: {
    fontSize: 12,
  },
  listWrap: {
    marginTop: 2,
  },
  emiRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingVertical: 11,
  },
  emiRowLeft: {
    flex: 1,
    gap: 2,
  },
  emiRowDate: {
    fontSize: 14,
    fontWeight: '700',
  },
  emiRowSub: {
    fontSize: 12,
  },
  emiRowRight: {
    alignItems: 'flex-end',
    gap: 4,
  },
  emiRowAmount: {
    fontSize: 14,
    fontWeight: '800',
  },
  emiRowBadges: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  emiStatusTag: {
    fontSize: 10,
    fontWeight: '700',
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 999,
    overflow: 'hidden',
  },
  payEmiChip: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  payEmiText: {
    fontSize: 10,
    fontWeight: '800',
  },
  inlineEmpty: {
    alignItems: 'center',
    gap: 6,
    paddingVertical: 14,
    paddingHorizontal: 10,
  },
  inlineEmptyIcon: {
    width: 44,
    height: 44,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 2,
  },
  inlineEmptyTitle: {
    fontSize: 15,
    fontWeight: '700',
  },
  inlineEmptyBody: {
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 18,
  },
  repaymentRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
    paddingVertical: 11,
  },
  repaymentCopy: {
    flex: 1,
    gap: 2,
  },
  repaymentTopLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  repaymentDate: {
    fontSize: 14,
    fontWeight: '700',
  },
  repaymentTypeTag: {
    fontSize: 10,
    fontWeight: '700',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
    overflow: 'hidden',
  },
  repaymentMeta: {
    fontSize: 12,
  },
  repaymentBalance: {
    fontSize: 11,
    marginTop: 2,
  },
  repaymentRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  repaymentAmount: {
    fontSize: 15,
    fontWeight: '800',
  },
  deleteRepaymentBtn: {
    width: 32,
    height: 32,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  expandButton: {
    borderTopWidth: 1,
    paddingTop: 12,
    paddingBottom: 2,
    alignItems: 'center',
  },
  expandText: {
    fontSize: 13,
    fontWeight: '700',
  },
  timelineList: {
    paddingTop: 4,
  },
  timelineRow: {
    flexDirection: 'row',
    gap: 12,
  },
  timelineRail: {
    alignItems: 'center',
    width: 30,
  },
  timelineIcon: {
    width: 30,
    height: 30,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  timelineLine: {
    width: 2,
    flex: 1,
    marginTop: 4,
    marginBottom: 4,
    borderRadius: 1,
  },
  timelineBody: {
    flex: 1,
    gap: 2,
    paddingTop: 3,
  },
  timelineHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  timelineTitle: {
    flex: 1,
    fontSize: 14,
    fontWeight: '700',
  },
  timelineAmount: {
    fontSize: 13,
    fontWeight: '800',
  },
  timelineDate: {
    fontSize: 12,
  },
});
