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
import SettingRow from '../../../app/components/SettingRow/SettingRow';
import Button from '../../../shared/components/Button/Button';
import type { Palette } from '../../../shared/theme/makeStyles';
import { makeStyles } from '../../../shared/theme/makeStyles';
import { useSheetSwipe } from '../../../shared/theme/useSheetSwipe';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type {
  MutualFund,
  MutualFundCategory,
  MutualFundInput,
  MutualFundInvestmentType,
  MutualFundRecurringSchedule,
} from '../../../shared/types/domain';
import { formatDisplayDate, parseDateInput, toLocalDateString } from '../../../shared/utils/dates';
import { parseRupeeInput } from '../../../shared/utils/money';
import { MF_CATEGORY_OPTIONS, validateMutualFundInput } from '../services/mutualFunds';
import { makeInvestmentStyles } from '../utils/investmentStyles';
import { FormInput } from './FixedDepositForm';

const INVESTMENT_TYPE_CHOICES = [
  { label: 'Lumpsum', value: 'lumpsum' },
  { label: 'SIP (Monthly)', value: 'sip' },
];

export default function MutualFundForm({
  fund = null,
  schedule = null,
  globalNotificationsEnabled,
  colors,
  styles,
  featureStyles,
  onClose,
  onSave,
}: {
  fund?: MutualFund | null;
  schedule?: MutualFundRecurringSchedule | null;
  globalNotificationsEnabled: boolean;
  colors: Palette;
  styles: ReturnType<typeof makeStyles>;
  featureStyles: ReturnType<typeof makeInvestmentStyles>;
  onClose: () => void;
  onSave: (input: MutualFundInput) => Promise<void>;
}) {
  const isEdit = fund != null;
  const [name, setName] = useState(fund?.name ?? '');
  const [category, setCategory] = useState<MutualFundCategory>(fund?.category ?? 'flexi_cap');
  const [investmentType, setInvestmentType] = useState<MutualFundInvestmentType>(
    fund?.investmentType ?? 'sip',
  );
  const [amount, setAmount] = useState(() => {
    if (!fund) return '';
    if (fund.investmentType === 'sip') {
      const amountPaise = schedule?.amountPaise ?? fund.initialAmountPaise;
      return (amountPaise / 100).toFixed(2);
    }
    return (fund.initialAmountPaise / 100).toFixed(2);
  });
  const [startDate, setStartDate] = useState(
    formatDisplayDate(fund?.startDate ?? toLocalDateString()),
  );
  const [hasEndDate, setHasEndDate] = useState(Boolean(schedule?.endDate));
  const [endDate, setEndDate] = useState(
    schedule?.endDate ? formatDisplayDate(schedule.endDate) : '',
  );
  const [reminderEnabled, setReminderEnabled] = useState(schedule?.reminderEnabled ?? true);
  const [notes, setNotes] = useState(fund?.notes ?? '');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inProgress = useRef(false);
  const insets = useSafeAreaInsets();
  const swipe = useSheetSwipe(onClose, true);

  if (fund && fund.status === 'closed') {
    return null;
  }

  const save = async () => {
    if (inProgress.current) return;
    inProgress.current = true;
    setError(null);
    try {
      const parsedAmount = parseRupeeInput(amount);
      const parsedStartDate = parseDateInput(startDate);
      const parsedEndDate = hasEndDate && endDate.trim() ? parseDateInput(endDate) : null;

      const input: MutualFundInput = {
        name,
        category,
        investmentType,
        startDate: parsedStartDate,
        amountPaise: parsedAmount,
        endDate: parsedEndDate,
        reminderEnabled: investmentType === 'sip' ? reminderEnabled : undefined,
        notes: notes.trim() || null,
      };

      const validation = validateMutualFundInput(input);
      if (validation) {
        setError(validation);
        return;
      }

      setSaving(true);
      await onSave(input);
      onClose();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : fund
            ? 'Could not save changes.'
            : 'Could not create mutual fund.',
      );
    } finally {
      inProgress.current = false;
      setSaving(false);
    }
  };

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
                  {fund ? 'Edit Mutual Fund' : 'Add Mutual Fund'}
                </Text>
                <Text style={styles.smallMuted}>
                  {fund
                    ? 'Values are stored privately on this device.'
                    : 'Stored securely on this device.'}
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
            <FormInput
              label="Fund Name"
              value={name}
              onChangeText={setName}
              placeholder="e.g. Parag Parikh Flexi Cap Fund"
              colors={colors}
              styles={featureStyles}
            />

            <Text style={featureStyles.formLabel}>Fund Category</Text>
            <ChoiceRow
              choices={MF_CATEGORY_OPTIONS}
              selected={category}
              onSelect={(val) => setCategory(val as MutualFundCategory)}
              styles={styles}
            />

            <Text style={featureStyles.formLabel}>Investment Type</Text>
            <ChoiceRow
              choices={INVESTMENT_TYPE_CHOICES}
              selected={investmentType}
              onSelect={(val) => setInvestmentType(val as MutualFundInvestmentType)}
              styles={styles}
              disabled={isEdit}
            />

            <FormInput
              label={
                investmentType === 'lumpsum' ? 'Investment Amount (₹)' : 'Monthly SIP Amount (₹)'
              }
              value={amount}
              onChangeText={setAmount}
              placeholder="0.00"
              keyboardType="decimal-pad"
              colors={colors}
              styles={featureStyles}
            />

            <View>
              <Text style={featureStyles.formLabel}>
                {investmentType === 'lumpsum' ? 'Investment Date' : 'SIP Start Date'}
              </Text>
              <CalendarDateField
                value={startDate}
                onChange={setStartDate}
                label={investmentType === 'lumpsum' ? 'Investment Date' : 'SIP Start Date'}
                allowFuture={false}
                allowClear={false}
                disabled={isEdit}
                colors={colors}
                styles={styles}
              />
            </View>

            {investmentType === 'sip' ? (
              <>
                <SettingRow
                  label="Has End Date"
                  detail={hasEndDate ? 'SIP has a fixed end date' : 'Ongoing SIP (no end date)'}
                  styles={styles}
                >
                  <Switch value={hasEndDate} onValueChange={setHasEndDate} disabled={isEdit} />
                </SettingRow>

                {hasEndDate ? (
                  <View>
                    <Text style={featureStyles.formLabel}>SIP End Date</Text>
                    <CalendarDateField
                      value={endDate}
                      onChange={setEndDate}
                      label="SIP End Date"
                      allowFuture
                      allowClear
                      disabled={isEdit}
                      colors={colors}
                      styles={styles}
                    />
                  </View>
                ) : null}

                <SettingRow
                  label="SIP Due Reminders"
                  detail={
                    globalNotificationsEnabled
                      ? 'Notify me on monthly SIP due dates'
                      : 'Also enable notifications in Settings'
                  }
                  styles={styles}
                >
                  <Switch
                    value={reminderEnabled}
                    onValueChange={setReminderEnabled}
                    disabled={isEdit}
                  />
                </SettingRow>
              </>
            ) : null}

            <FormInput
              label="Notes (Optional)"
              value={notes}
              onChangeText={setNotes}
              placeholder="e.g. Growth option, direct plan"
              colors={colors}
              styles={featureStyles}
            />

            {error ? <Text style={featureStyles.formError}>{error}</Text> : null}

            <Button
              label={saving ? 'Saving…' : fund ? 'Save changes' : 'Save Fund'}
              disabled={saving}
              onPress={save}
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
