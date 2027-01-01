import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useCallback, useMemo, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { showAppAlert } from '../../../shared/components/AppDialog';
import { formatDisplayDate, toLocalDateString } from '../../../shared/utils/dates';
import {
  calculateFixedDeposit,
  calculateMaturityDate,
  summarizeFixedDeposits,
} from '../services/fixedDeposits';
import { formatPaise } from '../../../shared/utils/format';
import type {
  FixedDeposit,
  FixedDepositForeclosureInput,
  FixedDepositInput,
} from '../../../shared/types/domain';
import Button from '../../../shared/components/Button/Button';
import Card from '../../../shared/components/Card/Card';
import SectionHeading from '../../../shared/components/SectionHeading/SectionHeading';
import type { Palette } from '../../../shared/theme/makeStyles';
import { makeStyles } from '../../../shared/theme/makeStyles';
import FixedDepositDetails from '../components/FixedDepositDetails';
import FixedDepositForeclosureForm from '../components/FixedDepositForeclosureForm';
import FixedDepositForm from '../components/FixedDepositForm';
import InvestmentStatusTag from '../components/InvestmentStatusTag';
import { makeInvestmentStyles } from '../utils/investmentStyles';
import { useLocalBackHandler } from '../../../navigation/AppBackHandler';
import HeaderActions from '../../../shared/components/HeaderActions/HeaderActions';
import StickyScreenHeader from '../../../shared/components/StickyScreenHeader/StickyScreenHeader';

type Props = {
  deposits: FixedDeposit[];
  hideAmounts: boolean;
  colors: Palette;
  styles: ReturnType<typeof makeStyles>;
  onCreate: (input: FixedDepositInput) => Promise<void>;
  onUpdate: (id: string, input: FixedDepositInput) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onCloseEarly: (id: string, input: FixedDepositForeclosureInput) => Promise<void>;
  onReinvest: (id: string, input: FixedDepositInput) => Promise<void>;
  onBack: () => void;
  initialSelectedId?: string | null;
  onOpenVault?: () => void;
  onOpenSettings?: () => void;
};

export default function FixedDepositScreen({
  onBack,
  initialSelectedId = null,
  deposits,
  hideAmounts,
  colors,
  styles,
  onCreate,
  onUpdate,
  onDelete,
  onCloseEarly,
  onReinvest,
  onOpenVault,
  onOpenSettings,
}: Props) {
  const featureStyles = useMemo(() => makeInvestmentStyles(colors), [colors]);
  const today = toLocalDateString();
  const summary = summarizeFixedDeposits(deposits, today);
  const [selectedId, setSelectedId] = useState<string | null>(initialSelectedId);
  const [formVisible, setFormVisible] = useState(false);
  const [formDeposit, setFormDeposit] = useState<FixedDeposit | null>(null);
  const [formInitialInput, setFormInitialInput] = useState<FixedDepositInput | null>(null);
  const [reinvestmentSource, setReinvestmentSource] = useState<FixedDeposit | null>(null);
  const [reinvestmentProceeds, setReinvestmentProceeds] = useState<number | null>(null);
  const [foreclosureVisible, setForeclosureVisible] = useState(false);
  const selectedDeposit = deposits.find((deposit) => deposit.id === selectedId);
  const closeDetails = useCallback(() => setSelectedId(null), []);
  useLocalBackHandler(!!selectedDeposit, 2, closeDetails);

  const openNewForm = () => {
    setFormDeposit(null);
    setFormInitialInput(null);
    setReinvestmentSource(null);
    setReinvestmentProceeds(null);
    setFormVisible(true);
  };
  const openEditForm = (deposit: FixedDeposit) => {
    setFormDeposit(deposit);
    setFormInitialInput(null);
    setReinvestmentSource(null);
    setReinvestmentProceeds(null);
    setFormVisible(true);
  };
  const openReinvestmentForm = (deposit: FixedDeposit) => {
    const calculation = calculateFixedDeposit(deposit, today);
    if (calculation.status !== 'matured') return;
    const initialInput: FixedDepositInput = {
      bankName: deposit.bankName,
      principalPaise: calculation.expectedMaturityAmountPaise,
      interestRate: deposit.interestRate,
      startDate: deposit.maturityDate,
      tenure: { ...deposit.tenure },
      maturityDate: calculateMaturityDate(deposit.maturityDate, deposit.tenure),
      payoutType: deposit.payoutType,
      compoundingFrequency: deposit.compoundingFrequency,
      notes: deposit.notes ?? null,
    };
    setFormDeposit(null);
    setFormInitialInput(initialInput);
    setReinvestmentSource(deposit);
    setReinvestmentProceeds(calculation.expectedMaturityAmountPaise);
    setFormVisible(true);
  };
  const closeForm = () => setFormVisible(false);

  const deleteSelected = () => {
    if (!selectedDeposit) return;
    showAppAlert(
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
                showAppAlert(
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
    const relatedDeposit = selectedDeposit.reinvestedToId
      ? deposits.find((deposit) => deposit.id === selectedDeposit.reinvestedToId)
      : selectedDeposit.reinvestedFromId
        ? deposits.find((deposit) => deposit.id === selectedDeposit.reinvestedFromId)
        : undefined;
    return (
      <>
        <FixedDepositDetails
          deposit={selectedDeposit}
          calculation={calculation}
          hideAmounts={hideAmounts}
          colors={colors}
          styles={styles}
          featureStyles={featureStyles}
          onBack={closeDetails}
          onEdit={() => openEditForm(selectedDeposit)}
          onDelete={deleteSelected}
          onCloseEarly={() => setForeclosureVisible(true)}
          onReinvest={() => openReinvestmentForm(selectedDeposit)}
          relatedDeposit={relatedDeposit}
        />
        {foreclosureVisible ? (
          <FixedDepositForeclosureForm
            visible={foreclosureVisible}
            deposit={selectedDeposit}
            maturityAmountPaise={calculation.expectedMaturityAmountPaise}
            hideAmounts={hideAmounts}
            colors={colors}
            styles={styles}
            featureStyles={featureStyles}
            onClose={() => setForeclosureVisible(false)}
            onConfirm={async (input) => {
              await onCloseEarly(selectedDeposit.id, input);
            }}
          />
        ) : null}
        {formVisible ? (
          <FixedDepositForm
            key={formDeposit?.id ?? reinvestmentSource?.id ?? 'new'}
            visible={formVisible}
            deposit={formDeposit}
            initialInput={formInitialInput}
            isReinvestment={Boolean(reinvestmentSource)}
            maturityProceedsPaise={reinvestmentProceeds}
            hideAmounts={hideAmounts}
            colors={colors}
            styles={styles}
            featureStyles={featureStyles}
            onClose={closeForm}
            onSave={async (input) => {
              if (reinvestmentSource) await onReinvest(reinvestmentSource.id, input);
              else if (formDeposit) await onUpdate(formDeposit.id, input);
              else await onCreate(input);
            }}
          />
        ) : null}
      </>
    );
  }

  return (
    <View style={styles.screen}>
      <StickyScreenHeader>
        <View style={styles.header}>
          <Pressable
            style={styles.headerIcon}
            accessibilityRole="button"
            accessibilityLabel="Back to Investments"
            onPress={onBack}
          >
            <MaterialCommunityIcons name="arrow-left" size={22} color={colors.text} />
          </Pressable>
          <Text style={styles.pageTitle}>Fixed Deposits</Text>
          {onOpenVault && onOpenSettings ? (
            <HeaderActions
              styles={styles}
              colors={colors}
              onOpenVault={onOpenVault}
              onOpenSettings={onOpenSettings}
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
            <Text style={featureStyles.summaryLabel}>Total investment value</Text>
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
            {formatPaise(summary.totalValuePaise, hideAmounts)}
          </Text>
          <View style={featureStyles.summaryDivider} />
          <View style={featureStyles.summaryValues}>
            <View style={featureStyles.summaryColumn}>
              <Text style={featureStyles.summarySubLabel}>Principal invested</Text>
              <Text style={featureStyles.summarySubValue} numberOfLines={1} adjustsFontSizeToFit>
                {formatPaise(summary.principalPaise, hideAmounts)}
              </Text>
            </View>
            <View style={[featureStyles.summaryColumn, featureStyles.summaryRight]}>
              <Text style={featureStyles.summarySubLabel}>Accumulated interest</Text>
              <Text style={featureStyles.summarySubValue} numberOfLines={1} adjustsFontSizeToFit>
                {formatPaise(summary.accumulatedInterestPaise, hideAmounts)}
              </Text>
            </View>
          </View>
        </View>

        <Card styles={styles}>
          <SectionHeading
            title={`Fixed Deposits (${summary.activeCount})`}
            actionLabel={deposits.length > 0 ? '＋ Add FD' : undefined}
            onAction={deposits.length > 0 ? openNewForm : undefined}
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
              {deposits
                .filter((deposit) => {
                  const status = calculateFixedDeposit(deposit, today).status;
                  return status === 'active' || status === 'upcoming';
                })
                .map((deposit, index) =>
                  renderDepositCard(
                    deposit,
                    today,
                    setSelectedId,
                    hideAmounts,
                    colors,
                    styles,
                    featureStyles,
                    index === 0,
                  ),
                )}
            </View>
          )}
        </Card>
        {deposits.some((deposit) => {
          const status = calculateFixedDeposit(deposit, today).status;
          return status === 'matured' || status === 'closed_early' || status === 'reinvested';
        }) ? (
          <Card styles={styles}>
            <SectionHeading title="Closed / Completed" styles={styles} />
            {deposits
              .filter((deposit) => {
                const status = calculateFixedDeposit(deposit, today).status;
                return status === 'matured' || status === 'closed_early' || status === 'reinvested';
              })
              .map((deposit, index) =>
                renderDepositCard(
                  deposit,
                  today,
                  setSelectedId,
                  hideAmounts,
                  colors,
                  styles,
                  featureStyles,
                  index === 0,
                ),
              )}
          </Card>
        ) : null}
      </ScrollView>
      {formVisible ? (
        <FixedDepositForm
          key={formDeposit?.id ?? 'new'}
          visible={formVisible}
          deposit={formDeposit}
          initialInput={formInitialInput}
          isReinvestment={Boolean(reinvestmentSource)}
          maturityProceedsPaise={reinvestmentProceeds}
          hideAmounts={hideAmounts}
          colors={colors}
          styles={styles}
          featureStyles={featureStyles}
          onClose={closeForm}
          onSave={async (input) => {
            if (reinvestmentSource) await onReinvest(reinvestmentSource.id, input);
            else if (formDeposit) await onUpdate(formDeposit.id, input);
            else await onCreate(input);
          }}
        />
      ) : null}
    </View>
  );
}

function renderDepositCard(
  deposit: FixedDeposit,
  today: string,
  selectDeposit: (id: string) => void,
  hideAmounts: boolean,
  colors: Palette,
  styles: ReturnType<typeof makeStyles>,
  featureStyles: ReturnType<typeof makeInvestmentStyles>,
  isFirst = false,
) {
  const calculation = calculateFixedDeposit(deposit, today);
  return (
    <Pressable
      key={deposit.id}
      accessibilityRole="button"
      accessibilityLabel={`${deposit.bankName} fixed deposit. ${calculation.status}. Tap for details.`}
      style={({ pressed }) => [
        featureStyles.depositCard,
        isFirst && featureStyles.depositCardFirst,
        pressed && { opacity: 0.72 },
      ]}
      onPress={() => selectDeposit(deposit.id)}
    >
      <View style={featureStyles.depositHeader}>
        <View style={featureStyles.itemIcon}>
          <MaterialCommunityIcons name="bank-outline" size={20} color={colors.accent} />
        </View>
        <View style={featureStyles.depositName}>
          <Text numberOfLines={1} style={styles.rowTitle}>
            {deposit.bankName}
          </Text>
          <Text style={styles.smallMuted}>
            {formatDisplayDate(deposit.closureDate ?? deposit.maturityDate)}
            {deposit.closureDate ? ' closed' : ' maturity'}
          </Text>
        </View>
        <InvestmentStatusTag status={calculation.status} colors={colors} styles={featureStyles} />
      </View>
      <View style={featureStyles.depositValueRow}>
        <View style={featureStyles.depositValueGroup}>
          <Text style={featureStyles.depositMetricLabel}>
            {calculation.status === 'closed_early' ? 'Closure amount' : 'Estimated value'}
          </Text>
          <Text style={featureStyles.depositValue}>
            {formatPaise(calculation.currentValuePaise, hideAmounts)}
          </Text>
        </View>
        <View style={featureStyles.depositValueGroupRight}>
          <Text style={featureStyles.depositMetricLabel}>Interest accumulated</Text>
          <Text
            style={[
              featureStyles.interestValue,
              {
                color:
                  calculation.accumulatedInterestPaise > 0
                    ? colors.positive
                    : calculation.accumulatedInterestPaise < 0
                      ? colors.danger
                      : colors.muted,
              },
            ]}
          >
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
}

function formatTenure(deposit: FixedDeposit): string {
  const parts: string[] = [];
  if (deposit.tenure.years) parts.push(`${deposit.tenure.years} yr`);
  if (deposit.tenure.months) parts.push(`${deposit.tenure.months} mo`);
  if (deposit.tenure.days) parts.push(`${deposit.tenure.days} d`);
  return parts.join(' ') || '—';
}
