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
  View,
} from 'react-native';
import CalendarDateField from '../../../app/components/CalendarDateField/CalendarDateField';
import ChoiceRow from '../../../app/components/ChoiceRow/ChoiceRow';
import Button from '../../../shared/components/Button/Button';
import type { Palette } from '../../../shared/theme/makeStyles';
import { makeStyles } from '../../../shared/theme/makeStyles';
import { useSheetSwipe } from '../../../shared/theme/useSheetSwipe';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { MutualFund, MutualFundTransactionType } from '../../../shared/types/domain';
import { formatDisplayDate, parseDateInput, toLocalDateString } from '../../../shared/utils/dates';
import { parseRupeeInput } from '../../../shared/utils/money';
import { makeInvestmentStyles } from '../utils/investmentStyles';
import { FormInput } from './FixedDepositForm';

const TYPE_CHOICES = [
  { label: 'Lumpsum', value: 'lumpsum' },
  { label: 'SIP Installment', value: 'sip' },
  { label: 'Manual Addition', value: 'manual' },
];

export default function MfInvestmentForm({
  fund,
  colors,
  styles,
  featureStyles,
  onClose,
  onSubmit,
}: {
  fund: MutualFund;
  colors: Palette;
  styles: ReturnType<typeof makeStyles>;
  featureStyles: ReturnType<typeof makeInvestmentStyles>;
  onClose: () => void;
  onSubmit: (input: {
    amountPaise: number;
    transactionDate: string;
    transactionType: MutualFundTransactionType;
    notes?: string | null;
  }) => Promise<void>;
}) {
  const [amount, setAmount] = useState('');
  const [type, setType] = useState<MutualFundTransactionType>(
    fund.investmentType === 'sip' ? 'sip' : 'lumpsum',
  );
  const [date, setDate] = useState(formatDisplayDate(toLocalDateString()));
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inProgress = useRef(false);
  const insets = useSafeAreaInsets();
  const swipe = useSheetSwipe(onClose, true);

  const save = async () => {
    if (inProgress.current) return;
    inProgress.current = true;
    setError(null);
    try {
      const parsedAmount = parseRupeeInput(amount);
      if (parsedAmount <= 0) {
        setError('Amount must be greater than zero.');
        return;
      }
      const parsedDate = parseDateInput(date);
      if (!parsedDate) {
        setError('Investment date is invalid.');
        return;
      }
      if (parsedDate > toLocalDateString()) {
        setError('Investment date cannot be in the future.');
        return;
      }

      setSaving(true);
      await onSubmit({
        amountPaise: parsedAmount,
        transactionDate: parsedDate,
        transactionType: type,
        notes: notes.trim() || null,
      });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not add investment.');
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
                <Text style={styles.modalTitle}>Add Investment</Text>
                <Text style={styles.smallMuted}>{fund.name}</Text>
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
              label="Investment Amount (₹)"
              value={amount}
              onChangeText={setAmount}
              placeholder="0.00"
              keyboardType="decimal-pad"
              colors={colors}
              styles={featureStyles}
            />

            <Text style={featureStyles.formLabel}>Investment Type</Text>
            <ChoiceRow
              choices={TYPE_CHOICES}
              selected={type}
              onSelect={(val) => setType(val as MutualFundTransactionType)}
              styles={styles}
            />

            <View>
              <Text style={featureStyles.formLabel}>Investment Date</Text>
              <CalendarDateField
                value={date}
                onChange={setDate}
                label="Investment Date"
                allowFuture={false}
                allowClear={false}
                colors={colors}
                styles={styles}
              />
            </View>

            <FormInput
              label="Notes (Optional)"
              value={notes}
              onChangeText={setNotes}
              placeholder="e.g. Additional purchase"
              colors={colors}
              styles={featureStyles}
            />

            {error ? <Text style={featureStyles.formError}>{error}</Text> : null}

            <Button
              label={saving ? 'Saving…' : 'Add Investment'}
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
