import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { formatDisplayDate } from '../../../shared/utils/dates';
import { calculateFixedDeposit, type FixedDepositCalculation } from '../services/fixedDeposits';
import { formatPaise } from '../../../shared/utils/format';
import type { FixedDeposit } from '../../../shared/types/domain';
import Button from '../../../shared/components/Button/Button';
import Card from '../../../shared/components/Card/Card';
import type { Palette } from '../../../shared/theme/makeStyles';
import { makeStyles } from '../../../shared/theme/makeStyles';
import { makeInvestmentStyles } from '../utils/investmentStyles';
import InvestmentStatusTag from './InvestmentStatusTag';

export default function FixedDepositDetails({
  deposit,
  calculation,
  hideAmounts,
  colors,
  styles,
  featureStyles,
  onBack,
  onEdit,
  onDelete,
  onCloseEarly,
  onReinvest,
  relatedDeposit,
}: {
  deposit: FixedDeposit;
  calculation: FixedDepositCalculation;
  hideAmounts: boolean;
  colors: Palette;
  styles: ReturnType<typeof makeStyles>;
  featureStyles: ReturnType<typeof makeInvestmentStyles>;
  onBack: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onCloseEarly: () => void;
  onReinvest: () => void;
  relatedDeposit?: FixedDeposit;
}) {
  return (
    <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
      <View style={styles.header}>
        <Pressable
          style={styles.headerIcon}
          accessibilityRole="button"
          accessibilityLabel="Back to Investments"
          onPress={onBack}
        >
          <MaterialCommunityIcons name="arrow-left" size={22} color={colors.text} />
        </Pressable>
        <Text style={styles.pageTitle}>FD details</Text>
        {calculation.status === 'active' || calculation.status === 'upcoming' ? (
          <View style={featureStyles.headerActions}>
            <Pressable
              style={styles.headerIcon}
              accessibilityRole="button"
              accessibilityLabel="Edit fixed deposit"
              onPress={onEdit}
            >
              <MaterialCommunityIcons name="pencil-outline" size={21} color={colors.accent} />
            </Pressable>
            <Pressable
              style={styles.headerIcon}
              accessibilityRole="button"
              accessibilityLabel="Delete fixed deposit"
              onPress={onDelete}
            >
              <MaterialCommunityIcons name="delete-outline" size={21} color={colors.danger} />
            </Pressable>
          </View>
        ) : null}
      </View>
      <Card styles={styles}>
        <View style={featureStyles.detailBankRow}>
          <View style={featureStyles.bankIcon}>
            <MaterialCommunityIcons name="bank-outline" size={24} color={colors.accent} />
          </View>
          <View style={featureStyles.flex}>
            <Text style={styles.sectionTitle}>{deposit.bankName}</Text>
            <Text style={styles.smallMuted}>Fixed deposit</Text>
          </View>
          <InvestmentStatusTag status={calculation.status} colors={colors} styles={featureStyles} />
        </View>
        <View style={featureStyles.detailValueBlock}>
          <Text style={featureStyles.detailValueLabel}>
            {calculation.status === 'closed_early'
              ? 'Final closure amount'
              : calculation.status === 'matured' || calculation.status === 'reinvested'
                ? 'Maturity amount'
                : 'Current estimated value'}
          </Text>
          <Text
            style={featureStyles.detailValue}
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.75}
          >
            {formatPaise(calculation.currentValuePaise, hideAmounts)}
          </Text>
        </View>
        <View style={featureStyles.detailsGrid}>
          <DetailValue
            label="Original principal"
            value={formatPaise(deposit.principalPaise, hideAmounts)}
            isTop
            styles={featureStyles}
            colors={colors}
          />
          <DetailValue
            label="Interest accumulated"
            value={formatPaise(calculation.accumulatedInterestPaise, hideAmounts)}
            accent
            isTop
            styles={featureStyles}
            colors={colors}
          />
          {deposit.payoutType !== 'cumulative' ? (
            <DetailValue
              label="Accrued, unpaid interest"
              value={formatPaise(calculation.accruedUnpaidInterestPaise, hideAmounts)}
              accent
              styles={featureStyles}
              colors={colors}
            />
          ) : null}
          {calculation.paidInterestPaise > 0 ? (
            <DetailValue
              label="Interest paid out"
              value={formatPaise(calculation.paidInterestPaise, hideAmounts)}
              styles={featureStyles}
              colors={colors}
            />
          ) : null}
          <DetailValue
            label="Annual interest rate"
            value={`${deposit.interestRate}%`}
            styles={featureStyles}
            colors={colors}
          />
          <DetailValue
            label="Expected maturity amount"
            value={formatPaise(calculation.expectedMaturityAmountPaise, hideAmounts)}
            styles={featureStyles}
            colors={colors}
          />
          <DetailValue
            label="Start date"
            value={formatDisplayDate(deposit.startDate)}
            styles={featureStyles}
            colors={colors}
          />
          <DetailValue
            label="Maturity date"
            value={formatDisplayDate(deposit.maturityDate)}
            styles={featureStyles}
            colors={colors}
          />
          <DetailValue
            label="Tenure"
            value={formatTenure(deposit)}
            styles={featureStyles}
            colors={colors}
          />
          <DetailValue
            label="Payout type"
            value={labelForPayout(deposit.payoutType)}
            styles={featureStyles}
            colors={colors}
          />
          <DetailValue
            label="Compounding frequency"
            value={labelForCompounding(deposit.compoundingFrequency)}
            styles={featureStyles}
            colors={colors}
          />
          <DetailValue
            label="Remaining tenure"
            value={
              calculation.status === 'matured'
                ? 'Matured'
                : calculation.status === 'closed_early'
                  ? 'Closed early'
                  : calculation.status === 'reinvested'
                    ? 'Reinvested'
                    : `${calculation.remainingDays} days`
            }
            styles={featureStyles}
            colors={colors}
          />
          {deposit.closureDate ? (
            <>
              <DetailValue
                label="Closure date"
                value={formatDisplayDate(deposit.closureDate)}
                styles={featureStyles}
                colors={colors}
              />
              <DetailValue
                label="Closure penalty"
                value={formatPaise(deposit.closurePenaltyPaise ?? 0, hideAmounts)}
                styles={featureStyles}
                colors={colors}
              />
              <DetailValue
                label="Closure interest rate"
                value={`${deposit.closureInterestRate ?? deposit.interestRate}%`}
                styles={featureStyles}
                colors={colors}
              />
              <DetailValue
                label="Estimated closure amount"
                value={formatPaise(deposit.closureEstimatedAmountPaise ?? 0, hideAmounts)}
                styles={featureStyles}
                colors={colors}
              />
              <DetailValue
                label="Total gain / loss"
                value={formatPaise(
                  calculation.currentValuePaise +
                    calculation.paidInterestPaise -
                    deposit.principalPaise,
                  hideAmounts,
                )}
                styles={featureStyles}
                colors={colors}
              />
              {deposit.closureActualAmountPaise != null ? (
                <DetailValue
                  label="Actual amount received"
                  value={formatPaise(deposit.closureActualAmountPaise, hideAmounts)}
                  styles={featureStyles}
                  colors={colors}
                />
              ) : null}
            </>
          ) : null}
          {deposit.reinvestedToId ? (
            <DetailValue
              label="Reinvested amount"
              value={formatPaise(deposit.reinvestedAmountPaise ?? 0, hideAmounts)}
              styles={featureStyles}
              colors={colors}
            />
          ) : null}
          {deposit.retainedProceedsPaise != null ? (
            <DetailValue
              label="Retained proceeds"
              value={formatPaise(deposit.retainedProceedsPaise, hideAmounts)}
              styles={featureStyles}
              colors={colors}
            />
          ) : null}
        </View>
        {relatedDeposit ? (
          <View style={featureStyles.relatedDeposit}>
            <Text style={featureStyles.detailLabel}>
              {deposit.reinvestedToId ? 'Reinvested into' : 'Reinvested from'}
            </Text>
            <Text style={featureStyles.relatedTitle}>{relatedDeposit.bankName}</Text>
            <Text style={styles.smallMuted}>
              {deposit.reinvestedToId
                ? `${formatPaise(calculation.expectedMaturityAmountPaise, hideAmounts)} → ${formatPaise(deposit.reinvestedAmountPaise ?? relatedDeposit.principalPaise, hideAmounts)}`
                : `${formatPaise(calculateFixedDeposit(relatedDeposit, relatedDeposit.maturityDate).expectedMaturityAmountPaise, hideAmounts)} → ${formatPaise(calculation.expectedMaturityAmountPaise, hideAmounts)}`}
              {' · '}
              {formatPaise(
                deposit.reinvestedToId
                  ? (deposit.retainedProceedsPaise ?? 0)
                  : deposit.principalPaise,
                hideAmounts,
              )}
              {deposit.reinvestedToId ? ' reinvested / retained' : ' new FD principal'}
            </Text>
          </View>
        ) : null}
        {deposit.closureNotes ? (
          <Text style={styles.smallMuted}>{deposit.closureNotes}</Text>
        ) : null}
        {deposit.notes?.trim() ? (
          <View style={[featureStyles.detailValueItem, featureStyles.detailFullWidth]}>
            <Text style={featureStyles.detailLabel}>Notes</Text>
            <Text style={featureStyles.detailValueText}>{deposit.notes.trim()}</Text>
          </View>
        ) : null}
        {calculation.status === 'active' ? (
          <Button
            label="Close FD Early"
            secondary
            onPress={onCloseEarly}
            styles={styles}
            colors={colors}
          />
        ) : null}
        {calculation.status === 'matured' ? (
          <Button label="Reinvest FD" onPress={onReinvest} styles={styles} colors={colors} />
        ) : null}
        <View style={featureStyles.estimateNoteBox}>
          <MaterialCommunityIcons name="information-outline" size={16} color={colors.muted} />
          <Text style={[featureStyles.flex, featureStyles.estimateNote]}>
            Values are estimates. Paid interest is not reinvested; actual bank calculations and
            payout dates may vary.
          </Text>
        </View>
      </Card>
    </ScrollView>
  );
}

function DetailValue({
  label,
  value,
  accent = false,
  isTop = false,
  styles,
  colors,
}: {
  label: string;
  value: string;
  accent?: boolean;
  isTop?: boolean;
  styles: ReturnType<typeof makeInvestmentStyles>;
  colors: Palette;
}) {
  return (
    <View style={[styles.detailValueItem, isTop && styles.detailValueItemTop]}>
      <Text style={styles.detailLabel}>{label}</Text>
      <Text style={[styles.detailValueText, accent && { color: colors.accent }]}>{value}</Text>
    </View>
  );
}

function formatTenure(deposit: FixedDeposit): string {
  const parts: string[] = [];
  if (deposit.tenure.years) parts.push(`${deposit.tenure.years} yr`);
  if (deposit.tenure.months) parts.push(`${deposit.tenure.months} mo`);
  if (deposit.tenure.days) parts.push(`${deposit.tenure.days} d`);
  return parts.join(' ') || '—';
}

function labelForPayout(value: FixedDeposit['payoutType']): string {
  return value === 'half_yearly' ? 'Half-yearly' : value[0].toUpperCase() + value.slice(1);
}

function labelForCompounding(value: FixedDeposit['compoundingFrequency']): string {
  return value === 'half_yearly' ? 'Half-yearly' : value[0].toUpperCase() + value.slice(1);
}
