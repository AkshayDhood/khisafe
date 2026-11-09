import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { formatDisplayDate, parseDateInput, toLocalDateString } from '../../../../domain/dates';
import {
  calculateMaturityDate,
  validateFixedDeposit,
} from '../../../../domain/fixedDeposits';
import { parseRupeeInput } from '../../../../domain/money';
import type {
  FixedDeposit,
  FixedDepositCompoundingFrequency,
  FixedDepositInput,
  FixedDepositPayoutType,
} from '../../../../domain/types';
import Button from '../Button/Button';
import CalendarDateField from '../CalendarDateField/CalendarDateField';
import ChoiceRow from '../ChoiceRow/ChoiceRow';
import type { Palette } from '../../../styles/makeStyles';
import { makeStyles } from '../../../styles/makeStyles';
import { makeInvestmentStyles } from './investmentStyles';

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
  colors,
  styles,
  featureStyles,
  onClose,
  onSave,
}: {
  visible: boolean;
  deposit: FixedDeposit | null;
  colors: Palette;
  styles: ReturnType<typeof makeStyles>;
  featureStyles: ReturnType<typeof makeInvestmentStyles>;
  onClose: () => void;
  onSave: (input: FixedDepositInput) => Promise<void>;
}) {
  const [bankName, setBankName] = useState(deposit?.bankName ?? '');
  const [principal, setPrincipal] = useState(
    deposit ? (deposit.principalPaise / 100).toFixed(2) : '',
  );
  const [rate, setRate] = useState(deposit ? String(deposit.interestRate) : '');
  const [startDate, setStartDate] = useState(
    deposit ? formatDisplayDate(deposit.startDate) : formatDisplayDate(toLocalDateString()),
  );
  const [years, setYears] = useState(String(deposit?.tenure.years ?? 1));
  const [months, setMonths] = useState(String(deposit?.tenure.months ?? 0));
  const [days, setDays] = useState(String(deposit?.tenure.days ?? 0));
  const [payoutType, setPayoutType] = useState<FixedDepositPayoutType>(
    deposit?.payoutType ?? 'cumulative',
  );
  const [compoundingFrequency, setCompoundingFrequency] =
    useState<FixedDepositCompoundingFrequency>(deposit?.compoundingFrequency ?? 'quarterly');
  const [maturityDate, setMaturityDate] = useState(
    deposit ? formatDisplayDate(deposit.maturityDate) : '',
  );
  const [maturityAdjusted, setMaturityAdjusted] = useState(() => {
    if (!deposit) return false;
    try {
      return deposit.maturityDate !== calculateMaturityDate(deposit.startDate, deposit.tenure);
    } catch {
      return true;
    }
  });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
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
      };
      const validation = validateFixedDeposit(input);
      if (validation) {
        setError(validation);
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

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={styles.modalBackdrop}
        behavior={Platform.OS === 'android' ? undefined : 'padding'}
      >
        <View style={styles.formSheet}>
          <View style={styles.modalHandle} />
          <View style={styles.modalHeader}>
            <View style={styles.flex}>
              <Text style={styles.modalTitle}>
                {deposit ? 'Edit Fixed Deposit' : 'Add Fixed Deposit'}
              </Text>
              <Text style={styles.smallMuted}>Values are stored privately on this device.</Text>
            </View>
            <Pressable style={styles.iconButton} onPress={onClose} accessibilityLabel="Close">
              <MaterialCommunityIcons name="close" size={22} color={colors.muted} />
            </Pressable>
          </View>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={featureStyles.formContent}
          >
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
              <Text style={featureStyles.formLabel}>Maturity date · estimated</Text>
              <CalendarDateField
                value={maturityAdjusted ? maturityDate : calculatedMaturity}
                onChange={(value) => {
                  setMaturityDate(value);
                  setMaturityAdjusted(true);
                }}
                label="Maturity date"
                allowFuture
                allowClear={false}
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
            {error ? <Text style={featureStyles.formError}>{error}</Text> : null}
            <Button
              label={saving ? 'Saving…' : deposit ? 'Save changes' : 'Add Fixed Deposit'}
              onPress={() => void save()}
              disabled={saving}
              styles={styles}
              colors={colors}
            />
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function FormInput({
  label,
  value,
  onChangeText,
  placeholder,
  keyboardType = 'default',
  colors,
  styles,
  compact = false,
}: {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  placeholder?: string;
  keyboardType?: 'default' | 'numeric' | 'decimal-pad';
  colors: Palette;
  styles: ReturnType<typeof makeInvestmentStyles>;
  compact?: boolean;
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
        style={styles.formInput}
      />
    </View>
  );
}

function digitsOnly(value: string): string {
  return value.replace(/[^\d]/g, '');
}
