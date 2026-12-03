import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useRef, useState } from 'react';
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
  calculateFixedDeposit,
  calculateMaturityDate,
  validateFixedDeposit,
} from '../services/fixedDeposits';
import { formatPaise } from '../../../shared/utils/format';
import { parseRupeeInput } from '../../../shared/utils/money';
import type {
  FixedDeposit,
  FixedDepositCompoundingFrequency,
  FixedDepositInput,
  FixedDepositPayoutType,
} from '../../../shared/types/domain';
import Button from '../../../shared/components/Button/Button';
import CalendarDateField from '../../../app/components/CalendarDateField/CalendarDateField';
import ChoiceRow from '../../../app/components/ChoiceRow/ChoiceRow';
import type { Palette } from '../../../shared/theme/makeStyles';
import { makeStyles } from '../../../shared/theme/makeStyles';
import { makeInvestmentStyles } from '../utils/investmentStyles';
import { useSheetSwipe } from '../../../shared/theme/useSheetSwipe';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

const PAYOUT_CHOICES = [
  { label: 'Cumulative', value: 'cumulative' },
  { label: 'Monthly', value: 'monthly' },
  { label: 'Quarterly', value: 'quarterly' },
  { label: 'Half-yearly', value: 'half_yearly' },
];

const COMPOUNDING_CHOICES = [
  { label: 'Monthly', value: 'monthly' },
  { label: 'Quarterly', value: 'quarterly' },
  { label: 'Half-yearly', value: 'half_yearly' },
  { label: 'Yearly', value: 'yearly' },
];

export default function FixedDepositForm({
  visible,
  deposit,
  initialInput = null,
  isReinvestment = false,
  maturityProceedsPaise = null,
  hideAmounts,
  colors,
  styles,
  featureStyles,
  onClose,
  onSave,
}: {
  visible: boolean;
  deposit: FixedDeposit | null;
  initialInput?: FixedDepositInput | null;
  isReinvestment?: boolean;
  maturityProceedsPaise?: number | null;
  hideAmounts: boolean;
  colors: Palette;
  styles: ReturnType<typeof makeStyles>;
  featureStyles: ReturnType<typeof makeInvestmentStyles>;
  onClose: () => void;
  onSave: (input: FixedDepositInput) => Promise<void>;
}) {
  const initial = deposit ?? initialInput;
  const [bankName, setBankName] = useState(initial?.bankName ?? '');
  const [principal, setPrincipal] = useState(
    initial ? (initial.principalPaise / 100).toFixed(2) : '',
  );
  const [rate, setRate] = useState(initial ? String(initial.interestRate) : '');
  const [startDate, setStartDate] = useState(
    initial ? formatDisplayDate(initial.startDate) : formatDisplayDate(toLocalDateString()),
  );
  const [years, setYears] = useState(String(initial?.tenure.years ?? 1));
  const [months, setMonths] = useState(String(initial?.tenure.months ?? 0));
  const [days, setDays] = useState(String(initial?.tenure.days ?? 0));
  const [payoutType, setPayoutType] = useState<FixedDepositPayoutType>(
    initial?.payoutType ?? 'cumulative',
  );
  const [compoundingFrequency, setCompoundingFrequency] =
    useState<FixedDepositCompoundingFrequency>(initial?.compoundingFrequency ?? 'quarterly');
  const [maturityDate] = useState(initial ? formatDisplayDate(initial.maturityDate) : '');
  const [maturityAdjusted, setMaturityAdjusted] = useState(() => {
    if (!initial) return false;
    try {
      return initial.maturityDate !== calculateMaturityDate(initial.startDate, initial.tenure);
    } catch {
      return true;
    }
  });
  const [notes, setNotes] = useState(initial?.notes ?? '');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [reviewInput, setReviewInput] = useState<FixedDepositInput | null>(null);
  const submissionInProgress = useRef(false);

  const calculatedMaturity = (() => {
    try {
      return formatDisplayDate(
        calculateMaturityDate(parseDateInput(startDate), {
          years: Number(years),
          months: Number(months),
          days: Number(days),
        }),
      );
    } catch {
      return '';
    }
  })();
  const displayedMaturity = maturityAdjusted && maturityDate ? maturityDate : calculatedMaturity;

  const save = async () => {
    if (submissionInProgress.current) return;
    submissionInProgress.current = true;
    setError(null);
    try {
      if (!rate.trim()) {
        setError('Annual interest rate is required.');
        return;
      }
      const input: FixedDepositInput = {
        bankName,
        principalPaise: parseRupeeInput(principal),
        interestRate: Number(rate),
        startDate: parseDateInput(startDate),
        tenure: { years: Number(years), months: Number(months), days: Number(days) },
        maturityDate: parseDateInput(displayedMaturity),
        payoutType,
        compoundingFrequency,
        notes: notes.trim() || null,
      };
      const validation = validateFixedDeposit(input);
      if (validation) {
        setError(validation);
        return;
      }
      if (isReinvestment) {
        if (maturityProceedsPaise == null || input.principalPaise > maturityProceedsPaise) {
          setError('Reinvestment amount cannot exceed the previous maturity proceeds.');
          return;
        }
        setReviewInput(input);
        return;
      }
      setSaving(true);
      await onSave(input);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save this fixed deposit.');
    } finally {
      submissionInProgress.current = false;
      setSaving(false);
    }
  };

  const confirmReinvestment = async () => {
    if (!reviewInput || saving || submissionInProgress.current) return;
    submissionInProgress.current = true;
    setSaving(true);
    setError(null);
    try {
      await onSave(reviewInput);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not reinvest this fixed deposit.');
    } finally {
      submissionInProgress.current = false;
      setSaving(false);
    }
  };

  const newMaturityAmount = reviewInput
    ? calculateFixedDeposit(
        {
          ...reviewInput,
          id: 'preview',
          createdAt: '',
          updatedAt: '',
        },
        reviewInput.maturityDate,
      ).expectedMaturityAmountPaise
    : 0;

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
              <View style={styles.flex}>
                <Text style={styles.modalTitle}>
                  {isReinvestment
                    ? reviewInput
                      ? 'Confirm reinvestment'
                      : 'Reinvest maturity proceeds'
                    : deposit
                      ? 'Edit Fixed Deposit'
                      : 'Add Fixed Deposit'}
                </Text>
                <Text style={styles.smallMuted}>
                  {isReinvestment
                    ? 'Review and adjust all details before confirming.'
                    : 'Values are stored privately on this device.'}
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
            {reviewInput ? (
              <>
                <Text style={featureStyles.estimateNote}>
                  Previous maturity proceeds: {formatPaise(maturityProceedsPaise ?? 0, hideAmounts)}
                </Text>
                <View style={featureStyles.detailsGrid}>
                  <ReviewValue label="Bank" value={reviewInput.bankName} styles={featureStyles} />
                  <ReviewValue
                    label="New principal"
                    value={formatPaise(reviewInput.principalPaise, hideAmounts)}
                    styles={featureStyles}
                  />
                  <ReviewValue
                    label="Retained proceeds"
                    value={formatPaise(
                      (maturityProceedsPaise ?? 0) - reviewInput.principalPaise,
                      hideAmounts,
                    )}
                    styles={featureStyles}
                  />
                  <ReviewValue
                    label="New maturity amount · estimate"
                    value={formatPaise(newMaturityAmount, hideAmounts)}
                    styles={featureStyles}
                  />
                  <ReviewValue
                    label="Start date"
                    value={formatDisplayDate(reviewInput.startDate)}
                    styles={featureStyles}
                  />
                  <ReviewValue
                    label="Maturity date"
                    value={formatDisplayDate(reviewInput.maturityDate)}
                    styles={featureStyles}
                  />
                </View>
                <Text style={featureStyles.estimateNote}>
                  Confirming creates a new FD and preserves the previous matured record.
                </Text>
              </>
            ) : (
              <>
                <FormInput
                  label="Bank name"
                  value={bankName}
                  onChangeText={setBankName}
                  placeholder="e.g. State Bank"
                  colors={colors}
                  styles={featureStyles}
                />
                <FormInput
                  label="Principal amount"
                  value={principal}
                  onChangeText={setPrincipal}
                  placeholder="0.00"
                  keyboardType="decimal-pad"
                  colors={colors}
                  styles={featureStyles}
                />
                <FormInput
                  label="Annual interest rate (%)"
                  value={rate}
                  onChangeText={setRate}
                  placeholder="e.g. 7.25"
                  keyboardType="decimal-pad"
                  colors={colors}
                  styles={featureStyles}
                />
                <View>
                  <Text style={featureStyles.formLabel}>FD start date</Text>
                  <CalendarDateField
                    value={startDate}
                    onChange={(value) => {
                      setStartDate(value);
                      setMaturityAdjusted(false);
                    }}
                    label="FD start date"
                    allowFuture
                    allowClear={false}
                    colors={colors}
                    styles={styles}
                  />
                </View>
                <Text style={featureStyles.formLabel}>Tenure</Text>
                <View style={featureStyles.tenureRow}>
                  <FormInput
                    label="Years"
                    value={years}
                    onChangeText={(value) => {
                      setYears(digitsOnly(value));
                      setMaturityAdjusted(false);
                    }}
                    keyboardType="numeric"
                    colors={colors}
                    styles={featureStyles}
                    compact
                  />
                  <FormInput
                    label="Months"
                    value={months}
                    onChangeText={(value) => {
                      setMonths(digitsOnly(value));
                      setMaturityAdjusted(false);
                    }}
                    keyboardType="numeric"
                    colors={colors}
                    styles={featureStyles}
                    compact
                  />
                  <FormInput
                    label="Days"
                    value={days}
                    onChangeText={(value) => {
                      setDays(digitsOnly(value));
                      setMaturityAdjusted(false);
                    }}
                    keyboardType="numeric"
                    colors={colors}
                    styles={featureStyles}
                    compact
                  />
                </View>
                <View>
                  <Text style={featureStyles.formLabel}>Maturity date · calculated</Text>
                  <CalendarDateField
                    value={displayedMaturity}
                    onChange={() => undefined}
                    label="Maturity date"
                    allowFuture
                    allowClear={false}
                    disabled
                    colors={colors}
                    styles={styles}
                  />
                </View>
                <Text style={featureStyles.formLabel}>Interest payout type</Text>
                <ChoiceRow
                  choices={PAYOUT_CHOICES}
                  selected={payoutType}
                  onSelect={(value) => setPayoutType(value as FixedDepositPayoutType)}
                  styles={styles}
                />
                <Text style={featureStyles.formLabel}>Compounding frequency</Text>
                <ChoiceRow
                  choices={COMPOUNDING_CHOICES}
                  selected={compoundingFrequency}
                  onSelect={(value) =>
                    setCompoundingFrequency(value as FixedDepositCompoundingFrequency)
                  }
                  styles={styles}
                />
                <FormInput
                  label="Notes · optional"
                  value={notes}
                  onChangeText={setNotes}
                  colors={colors}
                  styles={featureStyles}
                />
              </>
            )}
            {error ? <Text style={featureStyles.formError}>{error}</Text> : null}
            {reviewInput ? (
              <>
                <Button
                  label={saving ? 'Saving…' : 'Confirm reinvestment'}
                  onPress={() => void confirmReinvestment()}
                  disabled={saving}
                  styles={styles}
                  colors={colors}
                />
                <Button
                  label="Edit details"
                  secondary
                  onPress={() => setReviewInput(null)}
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
                  label={
                    saving
                      ? 'Saving…'
                      : deposit
                        ? 'Save changes'
                        : isReinvestment
                          ? 'Review reinvestment'
                          : 'Add Fixed Deposit'
                  }
                  onPress={() => void save()}
                  disabled={saving}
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

export function FormInput({
  label,
  value,
  onChangeText,
  placeholder,
  keyboardType = 'default',
  colors,
  styles,
  compact = false,
  editable = true,
}: {
  label: string;
  value: string;
  onChangeText?: (value: string) => void;
  placeholder?: string;
  keyboardType?: 'default' | 'numeric' | 'decimal-pad';
  colors: Palette;
  styles: ReturnType<typeof makeInvestmentStyles>;
  compact?: boolean;
  editable?: boolean;
}) {
  return (
    <View style={compact ? styles.tenureField : undefined}>
      <Text style={styles.formLabel}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={colors.muted}
        keyboardType={keyboardType}
        editable={editable}
        style={[styles.formInput, !editable && { opacity: 0.6 }]}
      />
    </View>
  );
}

function ReviewValue({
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

export function digitsOnly(value: string): string {
  return value.replace(/[^\d]/g, '');
}
