import { memo } from 'react';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { StyleSheet, Text, View } from 'react-native';
import MoneyAmount from '../../../shared/components/MoneyAmount/MoneyAmount';
import type { Palette } from '../../../shared/theme/makeStyles';
import type { LoanPortfolioSummary } from '../services/loanPresentation';

export const LoanSummaryCard = memo(function LoanSummaryCard({
  summary,
  hideAmounts,
  colors,
}: {
  summary: LoanPortfolioSummary;
  hideAmounts: boolean;
  colors: Palette;
}) {
  const totalOutstanding =
    summary.borrowedOutstandingPaise + summary.lentOutstandingPaise;

  return (
    <View
      style={[
        summaryStyles.card,
        { backgroundColor: colors.surface, borderColor: colors.border },
      ]}
    >
      <View style={summaryStyles.topRow}>
        <View style={summaryStyles.totalBlock}>
          <Text style={[summaryStyles.eyebrow, { color: colors.muted }]}>
            TOTAL OUTSTANDING
          </Text>
          <MoneyAmount
            amountPaise={totalOutstanding}
            hideAmounts={hideAmounts}
            align="start"
            style={[summaryStyles.totalValue, { color: colors.text }]}
          />
          <Text style={[summaryStyles.totalHint, { color: colors.muted }]}>
            {summary.activeBorrowedCount + summary.activeLentCount === 0
              ? 'All loans are settled'
              : `${summary.activeBorrowedCount} borrowed · ${summary.activeLentCount} lent active`}
          </Text>
        </View>
        <View style={[summaryStyles.iconBadge, { backgroundColor: colors.accentSoft }]}>
          <MaterialCommunityIcons
            name="scale-balance"
            size={22}
            color={colors.accent}
          />
        </View>
      </View>

      <View style={[summaryStyles.divider, { backgroundColor: colors.border }]} />

      <View style={summaryStyles.splitRow}>
        <View style={[summaryStyles.splitTile, { backgroundColor: colors.warningSoft }]}>
          <View style={summaryStyles.splitHeader}>
            <View style={[summaryStyles.miniIcon, { backgroundColor: colors.surface }]}>
              <MaterialCommunityIcons
                name="arrow-bottom-left"
                size={14}
                color={colors.warning}
              />
            </View>
            <Text style={[summaryStyles.splitLabel, { color: colors.warning }]}>
              I owe
            </Text>
          </View>
          <MoneyAmount
            amountPaise={summary.borrowedOutstandingPaise}
            hideAmounts={hideAmounts}
            align="start"
            style={[summaryStyles.splitAmount, { color: colors.text }]}
          />
          <Text style={[summaryStyles.splitMeta, { color: colors.muted }]} numberOfLines={1}>
            Total borrowed
          </Text>
          <MoneyAmount
            amountPaise={summary.totalBorrowedPrincipalPaise}
            hideAmounts={hideAmounts}
            compact
            align="start"
            style={[summaryStyles.splitSubAmount, { color: colors.muted }]}
          />
        </View>

        <View style={[summaryStyles.splitTile, { backgroundColor: colors.positiveSoft }]}>
          <View style={summaryStyles.splitHeader}>
            <View style={[summaryStyles.miniIcon, { backgroundColor: colors.surface }]}>
              <MaterialCommunityIcons
                name="arrow-top-right"
                size={14}
                color={colors.positive}
              />
            </View>
            <Text style={[summaryStyles.splitLabel, { color: colors.positive }]}>
              Owed to me
            </Text>
          </View>
          <MoneyAmount
            amountPaise={summary.lentOutstandingPaise}
            hideAmounts={hideAmounts}
            align="start"
            style={[summaryStyles.splitAmount, { color: colors.text }]}
          />
          <Text style={[summaryStyles.splitMeta, { color: colors.muted }]} numberOfLines={1}>
            Total lent
          </Text>
          <MoneyAmount
            amountPaise={summary.totalLentPrincipalPaise}
            hideAmounts={hideAmounts}
            compact
            align="start"
            style={[summaryStyles.splitSubAmount, { color: colors.muted }]}
          />
        </View>
      </View>
    </View>
  );
});

const summaryStyles = StyleSheet.create({
  card: {
    borderRadius: 20,
    borderWidth: 1,
    padding: 16,
    gap: 14,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
  },
  totalBlock: {
    flex: 1,
    gap: 2,
  },
  eyebrow: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1.2,
  },
  totalValue: {
    fontSize: 28,
    fontWeight: '800',
    letterSpacing: -0.6,
  },
  totalHint: {
    fontSize: 12,
    marginTop: 2,
  },
  iconBadge: {
    width: 44,
    height: 44,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  divider: {
    height: 1,
    width: '100%',
  },
  splitRow: {
    flexDirection: 'row',
    gap: 10,
  },
  splitTile: {
    flex: 1,
    borderRadius: 14,
    padding: 12,
    gap: 3,
  },
  splitHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 2,
  },
  miniIcon: {
    width: 22,
    height: 22,
    borderRadius: 7,
    alignItems: 'center',
    justifyContent: 'center',
  },
  splitLabel: {
    fontSize: 12,
    fontWeight: '700',
  },
  splitAmount: {
    fontSize: 18,
    fontWeight: '800',
    letterSpacing: -0.3,
  },
  splitMeta: {
    fontSize: 11,
    marginTop: 4,
  },
  splitSubAmount: {
    fontSize: 12,
    fontWeight: '700',
  },
});
