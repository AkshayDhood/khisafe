import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useState } from 'react';
import {
  Animated,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { formatDisplayDate, parseDateInput, toLocalDateString } from '../../../shared/utils/dates';
import {
  calculateFixedDepositForeclosure,
  type FixedDepositForeclosureCalculation,
} from '../services/fixedDeposits';
import { formatPaise } from '../../../shared/utils/format';
import { parseRupeeInput } from '../../../shared/utils/money';
import type { FixedDeposit, FixedDepositForeclosureInput } from '../../../shared/types/domain';
import Button from '../../../shared/components/Button/Button';
import CalendarDateField from '../../../app/components/CalendarDateField/CalendarDateField';
import type { Palette } from '../../../shared/theme/makeStyles';
import { makeStyles } from '../../../shared/theme/makeStyles';
import { makeInvestmentStyles } from '../utils/investmentStyles';
import { useSheetSwipe } from '../../../shared/theme/useSheetSwipe';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export default function FixedDepositForeclosureForm({
  visible,
  deposit,
  maturityAmountPaise,
  hideAmounts,
  colors,
  styles,
  featureStyles,
  onClose,
  onConfirm,
}: {
  visible: boolean;
  deposit: FixedDeposit;
  maturityAmountPaise: number;
  hideAmounts: boolean;
  colors: Palette;
  styles: ReturnType<typeof makeStyles>;
  featureStyles: ReturnType<typeof makeInvestmentStyles>;
  onClose: () => void;
  onConfirm: (input: FixedDepositForeclosureInput) => Promise<void>;
}) {
  const [closureDate, setClosureDate] = useState(formatDisplayDate(toLocalDateString()));
  const [revisedRate, setRevisedRate] = useState('');
  const [penalty, setPenalty] = useState('');
  const [actualAmount, setActualAmount] = useState('');
  const [notes, setNotes] = useState('');
  const [review, setReview] = useState<{
    input: FixedDepositForeclosureInput;
    calculation: FixedDepositForeclosureCalculation;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const getInput = (): FixedDepositForeclosureInput => ({
    closureDate: parseDateInput(closureDate),
    revisedInterestRate: revisedRate.trim() ? Number(revisedRate) : null,
    penaltyPaise: penalty.trim() ? parseRupeeInput(penalty) : null,
    actualAmountPaise: actualAmount.trim() ? parseRupeeInput(actualAmount) : null,
    notes: notes.trim() || null,
  });
  const liveCalculation = (() => {
    try {
      return calculateFixedDepositForeclosure(deposit, getInput());
    } catch {
      return null;
    }
  })();

  const showReview = () => {
    try {
      const input = getInput();
      const calculation = calculateFixedDepositForeclosure(deposit, input);
      setError(null);
      setReview({ input, calculation });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Enter valid foreclosure details.');
    }
  };

  const confirm = async () => {
    if (!review || saving) return;
    setSaving(true);
    setError(null);
    try {
      await onConfirm(review.input);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not close this fixed deposit.');
    } finally {
      setSaving(false);
    }
  };

  const insets = useSafeAreaInsets();
  const swipe = useSheetSwipe(onClose, visible);
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={styles.modalBackdrop}
        behavior={Platform.OS === 'android' ? 'height' : 'padding'}
      >
        <Animated.View
          style={[styles.formSheet, swipe.sheetStyle, { paddingBottom: insets.bottom }]}
        >
          <View {...swipe.panHandlers}>
            <View style={styles.modalHandle} />
            <View style={styles.modalHeader}>
              <View style={featureStyles.flex}>
                <Text style={styles.modalTitle}>
                  {review ? 'Review early closure' : 'Close FD early'}
                </Text>
                <Text style={styles.smallMuted}>
                  Premature payout is an estimate unless confirmed by your bank.
                </Text>
              </View>
              <Pressable style={styles.iconButton} onPress={onClose} accessibilityLabel="Close">
                <MaterialCommunityIcons name="close" size={22} color={colors.muted} />
              </Pressable>
            </View>
          </View>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={featureStyles.formContent}
          >
            {!review ? (
              <>
                <View style={featureStyles.detailsGrid}>
                  <Info
                    label="Original principal"
                    value={formatPaise(deposit.principalPaise, hideAmounts)}
                    styles={featureStyles}
                  />
                  <Info
                    label="FD start date"
                    value={formatDisplayDate(deposit.startDate)}
                    styles={featureStyles}
                  />
                  <Info
                    label="Original maturity date"
                    value={formatDisplayDate(deposit.maturityDate)}
                    styles={featureStyles}
                  />
                  <Info
                    label="Current date"
                    value={formatDisplayDate(toLocalDateString())}
                    styles={featureStyles}
                  />
                  <Info
                    label="Original interest rate"
                    value={`${deposit.interestRate}%`}
                    styles={featureStyles}
                  />
                  <Info
                    label="Compounding frequency"
                    value={labelFrequency(deposit.compoundingFrequency)}
                    styles={featureStyles}
                  />
                  <Info
                    label="Original maturity amount"
                    value={formatPaise(maturityAmountPaise, hideAmounts)}
                    styles={featureStyles}
                  />
                  <Info
                    label="Accrued interest at closure · estimated"
                    value={
                      liveCalculation
                        ? formatPaise(liveCalculation.accruedInterestPaise, hideAmounts)
                        : 'Enter valid closure terms'
                    }
                    styles={featureStyles}
                  />
                  <Info
                    label="Estimated premature closure amount"
                    value={
                      liveCalculation
                        ? formatPaise(liveCalculation.estimatedAmountPaise, hideAmounts)
                        : '—'
                    }
                    styles={featureStyles}
                  />
                </View>
                <Text style={featureStyles.formLabel}>Closure date</Text>
                <CalendarDateField
                  value={closureDate}
                  onChange={setClosureDate}
                  label="Closure date"
                  allowFuture={false}
                  allowClear={false}
                  colors={colors}
                  styles={styles}
                />
                <Input
                  label="Revised interest rate (%) · optional"
                  value={revisedRate}
                  onChangeText={setRevisedRate}
                  keyboardType="decimal-pad"
                  colors={colors}
                  styles={featureStyles}
                />
                <Input
                  label="Foreclosure penalty · optional"
                  value={penalty}
                  onChangeText={setPenalty}
                  keyboardType="decimal-pad"
                  colors={colors}
                  styles={featureStyles}
                />
                <Input
                  label="Actual amount received · optional"
                  value={actualAmount}
                  onChangeText={setActualAmount}
                  keyboardType="decimal-pad"
                  colors={colors}
                  styles={featureStyles}
                />
                <Input
                  label="Notes · optional"
                  value={notes}
                  onChangeText={setNotes}
                  colors={colors}
                  styles={featureStyles}
                />
                <Text style={featureStyles.estimateNote}>
                  Without bank-provided revised terms, the amount uses the original rate and remains
                  an estimate.
                </Text>
              </>
            ) : (
              <>
                <Text style={featureStyles.estimateNote}>
                  Closure date: {formatDisplayDate(review.input.closureDate)} ·{' '}
                  {review.calculation.usesActualAmount
                    ? 'Actual bank amount provided'
                    : 'Estimated payout'}
                </Text>
                <View style={featureStyles.detailsGrid}>
                  <Info
                    label="Principal invested"
                    value={formatPaise(deposit.principalPaise, hideAmounts)}
                    styles={featureStyles}
                  />
                  <Info
                    label="Interest earned until closure"
                    value={formatPaise(review.calculation.accruedInterestPaise, hideAmounts)}
                    styles={featureStyles}
                  />
                  <Info
                    label="Penalty / deduction"
                    value={formatPaise(review.calculation.penaltyPaise, hideAmounts)}
                    styles={featureStyles}
                  />
                  <Info
                    label="Final closure amount"
                    value={formatPaise(review.calculation.finalAmountPaise, hideAmounts)}
                    styles={featureStyles}
                  />
                  <Info
                    label="Total gain / loss"
                    value={formatPaise(review.calculation.totalGainPaise, hideAmounts)}
                    styles={featureStyles}
                  />
                </View>
                {review.input.actualAmountPaise == null ? (
                  <Text style={featureStyles.estimateNote}>
                    This payout is an estimate and may differ from the bank’s final amount.
                  </Text>
                ) : null}
                {review.input.notes ? (
                  <Text style={styles.smallMuted}>{review.input.notes}</Text>
                ) : null}
              </>
            )}
            {error ? <Text style={featureStyles.formError}>{error}</Text> : null}
            {review ? (
              <>
                <Button
                  label={saving ? 'Closing…' : 'Confirm closure'}
                  disabled={saving}
                  onPress={() => void confirm()}
                  styles={styles}
                  colors={colors}
                />
                <Button
                  label="Back"
                  secondary
                  onPress={() => setReview(null)}
                  styles={styles}
                  colors={colors}
                />
                <Pressable style={styles.cancelButton} onPress={onClose}>
                  <Text style={styles.cancelText}>Cancel</Text>
                </Pressable>
              </>
            ) : (
              <>
                <Button
                  label="Review closure"
                  onPress={showReview}
                  styles={styles}
                  colors={colors}
                />
                <Pressable style={styles.cancelButton} onPress={onClose}>
                  <Text style={styles.cancelText}>Cancel</Text>
                </Pressable>
              </>
            )}
          </ScrollView>
        </Animated.View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function Info({
  label,
  value,
  styles,
}: {
  label: string;
  value: string;
  styles: ReturnType<typeof makeInvestmentStyles>;
}) {
  return (
    <View style={styles.detailValueItem}>
      <Text style={styles.detailLabel}>{label}</Text>
      <Text style={styles.detailValueText}>{value}</Text>
    </View>
  );
}

function Input({
  label,
  value,
  onChangeText,
  keyboardType = 'default',
  colors,
  styles,
}: {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  keyboardType?: 'default' | 'decimal-pad';
  colors: Palette;
  styles: ReturnType<typeof makeInvestmentStyles>;
}) {
  return (
    <View>
      <Text style={styles.formLabel}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={onChangeText}
        keyboardType={keyboardType}
        placeholderTextColor={colors.muted}
        style={styles.formInput}
      />
    </View>
  );
}

function labelFrequency(value: FixedDeposit['compoundingFrequency']): string {
  return value === 'half_yearly' ? 'Half-yearly' : value[0].toUpperCase() + value.slice(1);
}
