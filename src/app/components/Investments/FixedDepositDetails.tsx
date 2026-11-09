import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { formatDisplayDate } from '../../../../domain/dates';
import type { FixedDepositCalculation } from '../../../../domain/fixedDeposits';
import { formatPaise } from '../../../../domain/format';
import type { FixedDeposit } from '../../../../domain/types';
import Card from '../Card/Card';
import type { Palette } from '../../../styles/makeStyles';
import { makeStyles } from '../../../styles/makeStyles';
import { makeInvestmentStyles } from './investmentStyles';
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
        <Text style={featureStyles.detailValueLabel}>Current estimated value</Text>
        <Text style={featureStyles.detailValue}>
          {formatPaise(calculation.currentValuePaise, hideAmounts)}
        </Text>
        <View style={featureStyles.detailsGrid}>
          <DetailValue
            label="Original principal"
            value={formatPaise(deposit.principalPaise, hideAmounts)}
            styles={featureStyles}
            colors={colors}
          />
          <DetailValue
            label="Interest accumulated"
            value={formatPaise(calculation.accumulatedInterestPaise, hideAmounts)}
            accent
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
                : `${calculation.remainingDays} days`
            }
            styles={featureStyles}
            colors={colors}
          />
        </View>
        <Text style={featureStyles.estimateNote}>
          Values are estimates. Paid interest is not reinvested; actual bank calculations and
          payout dates may vary.
        </Text>
      </Card>
    </ScrollView>
  );
}

function DetailValue({
  label,
  value,
  accent = false,
  styles,
  colors,
}: {
  label: string;
  value: string;
  accent?: boolean;
  styles: ReturnType<typeof makeInvestmentStyles>;
  colors: Palette;
}) {
  return (
    <View style={styles.detailValueItem}>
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
