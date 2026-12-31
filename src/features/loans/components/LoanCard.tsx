import { memo } from 'react';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import ProgressBar from '../../../shared/components/Charts/ProgressBar';
import MoneyAmount from '../../../shared/components/MoneyAmount/MoneyAmount';
import type { Palette } from '../../../shared/theme/makeStyles';
import type { Loan, LoanEmiSchedule } from '../../../shared/types/domain';
import { formatDisplayDate } from '../../../shared/utils/dates';
import { formatPaise } from '../../../shared/utils/format';
import {
  getLoanRepaymentProgress,
  getPersonInitials,
  type LoanStatus,
} from '../services/loanPresentation';
import { LoanStatusBadge } from './LoanStatusBadge';

export const LoanCard = memo(function LoanCard({
  loan,
  outstandingPaise,
  repaidPaise,
  status,
  emiSchedule,
  nextEmiDueDate,
  hideAmounts,
  colors,
  onPress,
  onOpenMenu,
}: {
  loan: Loan;
  outstandingPaise: number;
  repaidPaise: number;
  status: LoanStatus;
  emiSchedule: LoanEmiSchedule | null;
  nextEmiDueDate: string | null;
  hideAmounts: boolean;
  colors: Palette;
  onPress: () => void;
  onOpenMenu: () => void;
}) {
  const isSettled = status === 'settled';
  const isOverdue = status === 'overdue';
  const progress = getLoanRepaymentProgress(loan.principalPaise, repaidPaise, isSettled);
  const effectiveEmiAmount = emiSchedule
    ? Math.min(emiSchedule.amountPaise, Math.max(0, outstandingPaise))
    : 0;

  const avatarBg =
    status === 'settled'
      ? colors.positiveSoft
      : status === 'overdue'
        ? colors.dangerSoft
        : loan.direction === 'lent'
          ? colors.accentSoft
          : colors.warningSoft;
  const avatarFg =
    status === 'settled'
      ? colors.positive
      : status === 'overdue'
        ? colors.danger
        : loan.direction === 'lent'
          ? colors.accent
          : colors.warning;

  const barFill = isSettled
    ? colors.positive
    : isOverdue
      ? colors.danger
      : loan.direction === 'lent'
        ? colors.positive
        : colors.accent;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Open loan details for ${loan.personName}`}
      onPress={onPress}
      style={({ pressed }) => [
        cardStyles.container,
        {
          backgroundColor: colors.surface,
          borderColor: isOverdue ? colors.dangerSoft : colors.border,
        },
        pressed && { opacity: 0.9, transform: [{ scale: 0.992 }] },
      ]}
    >
      <View style={cardStyles.headerRow}>
        <View style={[cardStyles.avatar, { backgroundColor: avatarBg }]}>
          <Text style={[cardStyles.avatarText, { color: avatarFg }]}>
            {getPersonInitials(loan.personName)}
          </Text>
        </View>
        <View style={cardStyles.titleBlock}>
          <Text style={[cardStyles.personName, { color: colors.text }]} numberOfLines={1}>
            {loan.personName}
          </Text>
          <Text style={[cardStyles.subtitle, { color: colors.muted }]} numberOfLines={1}>
            {loan.notes?.trim()
              ? loan.notes.trim()
              : `Started ${formatDisplayDate(loan.localDate)}`}
          </Text>
        </View>
        <View style={cardStyles.headerRight}>
          <LoanStatusBadge status={status} colors={colors} />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`More actions for ${loan.personName}`}
            hitSlop={8}
            onPress={(event) => {
              event.stopPropagation();
              onOpenMenu();
            }}
            style={({ pressed }) => [
              cardStyles.menuButton,
              pressed && { backgroundColor: colors.surfaceAlt },
            ]}
          >
            <MaterialCommunityIcons name="dots-vertical" size={18} color={colors.muted} />
          </Pressable>
        </View>
      </View>

      <View style={cardStyles.amountRow}>
        <View style={cardStyles.primaryAmountBlock}>
          <Text style={[cardStyles.amountLabel, { color: colors.muted }]}>
            {isSettled
              ? 'Original principal'
              : loan.direction === 'borrowed'
                ? 'Outstanding (I owe)'
                : 'Outstanding (receivable)'}
          </Text>
          <MoneyAmount
            amountPaise={isSettled ? loan.principalPaise : outstandingPaise}
            hideAmounts={hideAmounts}
            align="start"
            style={[
              cardStyles.primaryAmount,
              { color: isOverdue ? colors.danger : colors.text },
            ]}
          />
        </View>
        <View style={cardStyles.principalBlock}>
          <Text style={[cardStyles.amountLabel, { color: colors.muted, textAlign: 'right' }]}>
            {isSettled ? 'Repaid' : 'Principal'}
          </Text>
          <MoneyAmount
            amountPaise={isSettled ? repaidPaise : loan.principalPaise}
            hideAmounts={hideAmounts}
            align="end"
            style={[cardStyles.secondaryAmount, { color: colors.text }]}
          />
        </View>
      </View>

      <View style={cardStyles.progressBlock}>
        <ProgressBar
          ratio={progress.ratio}
          trackColor={colors.surfaceAlt}
          fillColor={barFill}
          height={6}
        />
        <View style={cardStyles.progressMetaRow}>
          <Text style={[cardStyles.progressMeta, { color: colors.muted }]}>
            {progress.percent}% repaid
          </Text>
          <Text style={[cardStyles.progressMeta, { color: colors.muted }]} numberOfLines={1}>
            {isSettled
              ? 'Completed'
              : loan.dueDate
                ? `Due ${formatDisplayDate(loan.dueDate)}`
                : `Since ${formatDisplayDate(loan.localDate)}`}
          </Text>
        </View>
      </View>

      {!isSettled && emiSchedule && nextEmiDueDate ? (
        <View style={[cardStyles.emiStrip, { backgroundColor: colors.surfaceAlt }]}>
          <MaterialCommunityIcons
            name="calendar-clock-outline"
            size={14}
            color={isOverdue ? colors.danger : colors.accent}
          />
          <Text
            style={[
              cardStyles.emiText,
              { color: isOverdue ? colors.danger : colors.text },
            ]}
            numberOfLines={1}
          >
            Next EMI {formatPaise(effectiveEmiAmount, hideAmounts)} ·{' '}
            {formatDisplayDate(nextEmiDueDate)}
          </Text>
        </View>
      ) : null}
    </Pressable>
  );
});

const cardStyles = StyleSheet.create({
  container: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 15,
    gap: 12,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
  },
  avatar: {
    width: 42,
    height: 42,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: {
    fontSize: 15,
    fontWeight: '800',
    letterSpacing: 0.3,
  },
  titleBlock: {
    flex: 1,
    gap: 2,
  },
  personName: {
    fontSize: 16,
    fontWeight: '800',
    letterSpacing: -0.2,
  },
  subtitle: {
    fontSize: 12,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  menuButton: {
    width: 30,
    height: 30,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  amountRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: 12,
  },
  primaryAmountBlock: {
    flex: 1,
    gap: 2,
  },
  principalBlock: {
    alignItems: 'flex-end',
    gap: 2,
  },
  amountLabel: {
    fontSize: 11,
    fontWeight: '600',
  },
  primaryAmount: {
    fontSize: 22,
    fontWeight: '800',
    letterSpacing: -0.4,
  },
  secondaryAmount: {
    fontSize: 14,
    fontWeight: '700',
  },
  progressBlock: {
    gap: 6,
  },
  progressMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  progressMeta: {
    fontSize: 11,
    fontWeight: '600',
  },
  emiStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 10,
  },
  emiText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '700',
  },
});
