import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useRef, useState } from 'react';
import {
  Animated,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Switch,
  Text,
  View,
} from 'react-native';
import CalendarDateField from '../../../app/components/CalendarDateField/CalendarDateField';
import ChoiceRow from '../../../app/components/ChoiceRow/ChoiceRow';
import { useSheetSwipe } from '../../../shared/theme/useSheetSwipe';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import SettingRow from '../../../app/components/SettingRow/SettingRow';
import Button from '../../../shared/components/Button/Button';
import type { Palette } from '../../../shared/theme/makeStyles';
import { makeStyles } from '../../../shared/theme/makeStyles';
import type {
  FixedDepositCompoundingFrequency,
  RecurringDeposit,
  RecurringDepositFrequency,
  RecurringDepositInput,
} from '../../../shared/types/domain';
import { formatDisplayDate, parseDateInput, toLocalDateString } from '../../../shared/utils/dates';
import { parseRupeeInput } from '../../../shared/utils/money';
import { calculateMaturityDate, validateRecurringDeposit } from '../services/recurringDeposits';
import { makeInvestmentStyles } from '../utils/investmentStyles';
import { digitsOnly, FormInput } from './FixedDepositForm';

const FREQUENCY_CHOICES = [
  { label: 'Daily', value: 'daily' },
  { label: 'Weekly', value: 'weekly' },
  { label: 'Monthly', value: 'monthly' },
  { label: 'Quarterly', value: 'quarterly' },
  { label: 'Half-yearly', value: 'half_yearly' },
  { label: 'Yearly', value: 'yearly' },
];

const COMPOUNDING_CHOICES = [
  { label: 'Monthly', value: 'monthly' },
  { label: 'Quarterly', value: 'quarterly' },
  { label: 'Half-yearly', value: 'half_yearly' },
  { label: 'Yearly', value: 'yearly' },
];

export default function RecurringDepositForm({
  deposit,
  globalNotificationsEnabled,
  colors,
  styles,
  featureStyles,
  onClose,
  onSave,
}: {
  deposit: RecurringDeposit | null;
  globalNotificationsEnabled: boolean;
  colors: Palette;
  styles: ReturnType<typeof makeStyles>;
  featureStyles: ReturnType<typeof makeInvestmentStyles>;
  onClose: () => void;
  onSave: (input: RecurringDepositInput) => Promise<void>;
}) {
  const [bankName, setBankName] = useState(deposit?.bankName ?? '');
  const [instalment, setInstalment] = useState(
    deposit ? (deposit.instalmentPaise / 100).toFixed(2) : '',
  );
  const [frequency, setFrequency] = useState<RecurringDepositFrequency>(
    deposit?.instalmentFrequency ?? 'monthly',
  );
  const [rate, setRate] = useState(deposit ? String(deposit.interestRate) : '');
  const [startDate, setStartDate] = useState(
    formatDisplayDate(deposit?.startDate ?? toLocalDateString()),
  );
  const [years, setYears] = useState(String(deposit?.tenure.years ?? 1));
  const [months, setMonths] = useState(String(deposit?.tenure.months ?? 0));
  const [days, setDays] = useState(String(deposit?.tenure.days ?? 0));
  const [compounding, setCompounding] = useState<FixedDepositCompoundingFrequency>(
    deposit?.compoundingFrequency ?? 'quarterly',
  );
  const [notifications, setNotifications] = useState(deposit?.notificationsEnabled ?? true);
  const [notes, setNotes] = useState(deposit?.notes ?? '');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inProgress = useRef(false);
  const insets = useSafeAreaInsets();
  const swipe = useSheetSwipe(onClose, true);

  const tenure = { years: Number(years), months: Number(months), days: Number(days) };
  const maturity = (() => {
    try {
      return calculateMaturityDate(parseDateInput(startDate), tenure);
    } catch {
      return '';
    }
  })();

  const save = async () => {
    if (inProgress.current) return;
    inProgress.current = true;
    setError(null);
    try {
      if (!rate.trim()) {
        setError('Annual interest rate is required.');
        return;
      }
      const input: RecurringDepositInput = {
        bankName,
        instalmentPaise: parseRupeeInput(instalment),
        instalmentFrequency: frequency,
        interestRate: Number(rate),
        startDate: parseDateInput(startDate),
        tenure,
        maturityDate: maturity,
        compoundingFrequency: compounding,
        notificationsEnabled: notifications,
        notes: notes.trim() || null,
      };
      const validation = validateRecurringDeposit(input);
      if (validation) {
        setError(validation);
        return;
      }
      setSaving(true);
      await onSave(input);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save this recurring deposit.');
    } finally {
      inProgress.current = false;
      setSaving(false);
    }
  };

  const tenureInput = (label: string, value: string, set: (value: string) => void) => (
    <FormInput
      label={label}
      value={value}
      onChangeText={(text) => set(digitsOnly(text))}
      keyboardType="numeric"
      colors={colors}
      styles={featureStyles}
      compact
    />
  );

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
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
                  {deposit ? 'Edit Recurring Deposit' : 'Add Recurring Deposit'}
                </Text>
                <Text style={styles.smallMuted}>Values are stored privately on this device.</Text>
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
            <FormInput
              label="Bank name"
              value={bankName}
              onChangeText={setBankName}
              placeholder="e.g. State Bank"
              colors={colors}
              styles={featureStyles}
            />
            <FormInput
              label="Instalment amount"
              value={instalment}
              onChangeText={setInstalment}
              placeholder="0.00"
              keyboardType="decimal-pad"
              colors={colors}
              styles={featureStyles}
            />
            <Text style={featureStyles.formLabel}>Instalment frequency</Text>
            <ChoiceRow
              choices={FREQUENCY_CHOICES}
              selected={frequency}
              onSelect={(value) => setFrequency(value as RecurringDepositFrequency)}
              styles={styles}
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
              <Text style={featureStyles.formLabel}>RD start date</Text>
              <CalendarDateField
                value={startDate}
                onChange={setStartDate}
                label="RD start date"
                allowFuture
                allowClear={false}
                colors={colors}
                styles={styles}
              />
            </View>
            <Text style={featureStyles.formLabel}>Tenure</Text>
            <View style={featureStyles.tenureRow}>
              {tenureInput('Years', years, setYears)}
              {tenureInput('Months', months, setMonths)}
              {tenureInput('Days', days, setDays)}
            </View>
            <View>
              <Text style={featureStyles.formLabel}>Maturity date · calculated</Text>
              <CalendarDateField
                value={maturity ? formatDisplayDate(maturity) : ''}
                onChange={() => undefined}
                label="Maturity date"
                allowFuture
                allowClear={false}
                disabled
                colors={colors}
                styles={styles}
              />
            </View>
            <Text style={featureStyles.formLabel}>Compounding frequency</Text>
            <ChoiceRow
              choices={COMPOUNDING_CHOICES}
              selected={compounding}
              onSelect={(value) => setCompounding(value as FixedDepositCompoundingFrequency)}
              styles={styles}
            />
            <SettingRow
              label="Instalment reminders"
              detail={
                globalNotificationsEnabled
                  ? 'Notify me when an instalment is due'
                  : 'Also enable notifications in Settings'
              }
              styles={styles}
            >
              <Switch value={notifications} onValueChange={setNotifications} />
            </SettingRow>
            <FormInput
              label="Notes · optional"
              value={notes}
              onChangeText={setNotes}
              colors={colors}
              styles={featureStyles}
            />
            {error ? <Text style={featureStyles.formError}>{error}</Text> : null}
            <Button
              label={saving ? 'Saving…' : deposit ? 'Save changes' : 'Add Recurring Deposit'}
              onPress={() => void save()}
              disabled={saving}
              styles={styles}
              colors={colors}
            />
            <Pressable style={styles.cancelButton} onPress={onClose}>
              <Text style={styles.cancelText}>Cancel</Text>
            </Pressable>
          </ScrollView>
        </Animated.View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
