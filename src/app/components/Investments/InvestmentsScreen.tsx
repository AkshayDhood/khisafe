import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useMemo, useState } from 'react';
import { Alert, Pressable, ScrollView, Text, View } from 'react-native';
import { formatDisplayDate, toLocalDateString } from '../../../../domain/dates';
import { calculateFixedDeposit, summarizeFixedDeposits } from '../../../../domain/fixedDeposits';
import { formatPaise } from '../../../../domain/format';
import type { FixedDeposit, FixedDepositInput } from '../../../../domain/types';
import Button from '../Button/Button';
import Card from '../Card/Card';
import SectionHeading from '../SectionHeading/SectionHeading';
import type { Palette } from '../../../styles/makeStyles';
import { makeStyles } from '../../../styles/makeStyles';
import FixedDepositDetails from './FixedDepositDetails';
import FixedDepositForm from './FixedDepositForm';
import InvestmentStatusTag from './InvestmentStatusTag';
import { makeInvestmentStyles } from './investmentStyles';

type Props = {
  deposits: FixedDeposit[];
  hideAmounts: boolean;
  colors: Palette;
  styles: ReturnType<typeof makeStyles>;
  onCreate: (input: FixedDepositInput) => Promise<void>;
  onUpdate: (id: string, input: FixedDepositInput) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
};

export default function InvestmentsScreen({
  deposits,
  hideAmounts,
  colors,
  styles,
  onCreate,
  onUpdate,
  onDelete,
}: Props) {
  const featureStyles = useMemo(() => makeInvestmentStyles(colors), [colors]);
  const today = toLocalDateString();
  const summary = summarizeFixedDeposits(deposits, today);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [formVisible, setFormVisible] = useState(false);
  const [formDeposit, setFormDeposit] = useState<FixedDeposit | null>(null);
  const selectedDeposit = deposits.find((deposit) => deposit.id === selectedId);

  const openNewForm = () => {
    setFormDeposit(null);
    setFormVisible(true);
  };
  const openEditForm = (deposit: FixedDeposit) => {
    setFormDeposit(deposit);
    setFormVisible(true);
  };
  const closeForm = () => setFormVisible(false);

  const deleteSelected = () => {
    if (!selectedDeposit) return;
    Alert.alert(
      'Delete fixed deposit?',
      `Delete the ${selectedDeposit.bankName} fixed deposit? This cannot be undone.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => {
            void onDelete(selectedDeposit.id)
              .then(() => setSelectedId(null))
              .catch((cause: unknown) =>
                Alert.alert(
                  'Could not delete fixed deposit',
                  cause instanceof Error ? cause.message : 'Please try again.',
                ),
              );
          },
        },
      ],
    );
  };

  if (selectedDeposit) {
    const calculation = calculateFixedDeposit(selectedDeposit, today);
    return (
      <>
        <FixedDepositDetails
          deposit={selectedDeposit}
          calculation={calculation}
          hideAmounts={hideAmounts}
          colors={colors}
          styles={styles}
          featureStyles={featureStyles}
          onBack={() => setSelectedId(null)}
          onEdit={() => openEditForm(selectedDeposit)}
          onDelete={deleteSelected}
        />
        {formVisible ? (
          <FixedDepositForm
            key={formDeposit?.id ?? 'new'}
            visible={formVisible}
            deposit={formDeposit}
            colors={colors}
            styles={styles}
            featureStyles={featureStyles}
            onClose={closeForm}
            onSave={async (input) => {
              if (formDeposit) await onUpdate(formDeposit.id, input);
              else await onCreate(input);
            }}
          />
        ) : null}
      </>
    );
  }

  return (
    <>
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <View style={styles.header}>
          <View>
            <Text style={styles.eyebrow}>YOUR MONEY, IN ONE PLACE</Text>
            <Text style={styles.pageTitle}>Investments</Text>
          </View>
          <Button
            label="＋ Add FD"
            small
            onPress={openNewForm}
            styles={styles}
            colors={colors}
          />
        </View>

        <View style={featureStyles.summaryCard}>
          <Text style={featureStyles.summaryLabel}>Total investment value</Text>
          <Text style={featureStyles.summaryTotal}>
            {formatPaise(summary.totalValuePaise, hideAmounts)}
          </Text>
          <View style={featureStyles.summaryValues}>
            <View style={featureStyles.summaryColumn}>
              <Text style={featureStyles.summarySubLabel}>Principal invested</Text>
              <Text style={featureStyles.summarySubValue}>
                {formatPaise(summary.principalPaise, hideAmounts)}
              </Text>
            </View>
            <View style={[featureStyles.summaryColumn, featureStyles.summaryRight]}>
              <Text style={featureStyles.summarySubLabel}>Accumulated interest</Text>
              <Text style={featureStyles.summarySubValue}>
                {formatPaise(summary.accumulatedInterestPaise, hideAmounts)}
              </Text>
            </View>
          </View>
        </View>

        <Card styles={styles}>
          <SectionHeading
            title="Fixed Deposits"
            actionLabel={deposits.length ? '＋ Add FD' : undefined}
            onAction={deposits.length ? openNewForm : undefined}
            styles={styles}
          />
          {deposits.length === 0 ? (
            <View style={featureStyles.emptyState}>
              <View style={featureStyles.emptyIcon}>
                <MaterialCommunityIcons name="bank-outline" size={27} color={colors.accent} />
              </View>
              <Text style={featureStyles.emptyTitle}>No fixed deposits added yet</Text>
              <Text style={featureStyles.emptyBody}>
                Keep your deposits and estimated growth together in one place.
              </Text>
              <Button
                label="Add Fixed Deposit"
                onPress={openNewForm}
                styles={styles}
                colors={colors}
              />
            </View>
          ) : (
            <View>
              <Text style={featureStyles.activeCount}>
                {summary.activeCount} active
                {summary.maturedCount ? ` · ${summary.maturedCount} matured` : ''}
              </Text>
              {deposits.map((deposit) => {
                const calculation = calculateFixedDeposit(deposit, today);
                return (
                  <Pressable
                    key={deposit.id}
                    accessibilityRole="button"
                    accessibilityLabel={`${deposit.bankName} fixed deposit. ${calculation.status}. Tap for details.`}
                    style={featureStyles.depositCard}
                    onPress={() => setSelectedId(deposit.id)}
                  >
                    <View style={featureStyles.depositHeader}>
                      <View style={featureStyles.depositName}>
                        <Text numberOfLines={1} style={styles.rowTitle}>
                          {deposit.bankName}
                        </Text>
                        <Text style={styles.smallMuted}>
                          {formatDisplayDate(deposit.maturityDate)} maturity
                        </Text>
                      </View>
                      <InvestmentStatusTag
                        status={calculation.status}
                        colors={colors}
                        styles={featureStyles}
                      />
                    </View>
                    <View style={featureStyles.depositValueRow}>
                      <View style={featureStyles.depositValueGroup}>
                        <Text style={featureStyles.depositMetricLabel}>Estimated value</Text>
                        <Text style={featureStyles.depositValue}>
                          {formatPaise(calculation.currentValuePaise, hideAmounts)}
                        </Text>
                      </View>
                      <View style={featureStyles.depositValueGroupRight}>
                        <Text style={featureStyles.depositMetricLabel}>Interest accumulated</Text>
                        <Text style={featureStyles.interestValue}>
                          {formatPaise(calculation.accumulatedInterestPaise, hideAmounts)}
                        </Text>
                      </View>
                    </View>
                    <View style={featureStyles.depositFooter}>
                      <Text style={styles.smallMuted}>
                        Principal {formatPaise(deposit.principalPaise, hideAmounts)}
                      </Text>
                      <Text style={styles.smallMuted}>
                        {deposit.interestRate}% · {formatTenure(deposit)}
                      </Text>
                    </View>
                  </Pressable>
                );
              })}
            </View>
          )}
        </Card>
      </ScrollView>
      {formVisible ? (
        <FixedDepositForm
          key={formDeposit?.id ?? 'new'}
          visible={formVisible}
          deposit={formDeposit}
          colors={colors}
          styles={styles}
          featureStyles={featureStyles}
          onClose={closeForm}
          onSave={async (input) => {
            if (formDeposit) await onUpdate(formDeposit.id, input);
            else await onCreate(input);
          }}
        />
      ) : null}
    </>
  );
}

function formatTenure(deposit: FixedDeposit): string {
  const parts: string[] = [];
  if (deposit.tenure.years) parts.push(`${deposit.tenure.years} yr`);
  if (deposit.tenure.months) parts.push(`${deposit.tenure.months} mo`);
  if (deposit.tenure.days) parts.push(`${deposit.tenure.days} d`);
  return parts.join(' ') || '—';
}
