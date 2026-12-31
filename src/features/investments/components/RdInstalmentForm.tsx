import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useRef, useState } from 'react';
import {
  Animated,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  Text,
  View,
} from 'react-native';
import CalendarDateField from '../../../app/components/CalendarDateField/CalendarDateField';
import { useSheetSwipe } from '../../../shared/theme/useSheetSwipe';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Button from '../../../shared/components/Button/Button';
import type { Palette } from '../../../shared/theme/makeStyles';
import { makeStyles } from '../../../shared/theme/makeStyles';
import type { RecurringDepositInstalmentInput } from '../../../shared/types/domain';
import { formatDisplayDate, parseDateInput } from '../../../shared/utils/dates';
import { parseRupeeInput } from '../../../shared/utils/money';
import { makeInvestmentStyles } from '../utils/investmentStyles';
import { FormInput } from './FixedDepositForm';

export default function RdInstalmentForm({
  title,
  submitLabel,
  initialDate,
  initialAmountPaise,
  colors,
  styles,
  featureStyles,
  onClose,
  onSubmit,
}: {
  title: string;
  submitLabel: string;
  initialDate: string;
  initialAmountPaise: number;
  colors: Palette;
  styles: ReturnType<typeof makeStyles>;
  featureStyles: ReturnType<typeof makeInvestmentStyles>;
  onClose: () => void;
  onSubmit: (input: RecurringDepositInstalmentInput) => Promise<void>;
}) {
  const [date, setDate] = useState(formatDisplayDate(initialDate));
  const [amount, setAmount] = useState((initialAmountPaise / 100).toFixed(2));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inProgress = useRef(false);
  const insets = useSafeAreaInsets();
  const swipe = useSheetSwipe(onClose, true);

  const submit = async () => {
    if (inProgress.current) return;
    inProgress.current = true;
    setSaving(true);
    setError(null);
    try {
      await onSubmit({ amountPaise: parseRupeeInput(amount), localDate: parseDateInput(date) });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save this instalment.');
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
              <Text style={[styles.modalTitle, styles.flex]}>{title}</Text>
              <Pressable style={styles.iconButton} onPress={onClose} accessibilityLabel="Close">
                <MaterialCommunityIcons name="close" size={22} color={colors.muted} />
              </Pressable>
            </View>
          </View>
          <View style={featureStyles.formContent}>
            <View>
              <Text style={featureStyles.formLabel}>Date</Text>
              <CalendarDateField
                value={date}
                onChange={setDate}
                label="Instalment date"
                allowClear={false}
                colors={colors}
                styles={styles}
              />
            </View>
            <FormInput
              label="Amount"
              value={amount}
              onChangeText={setAmount}
              placeholder="0.00"
              keyboardType="decimal-pad"
              colors={colors}
              styles={featureStyles}
            />
            {error ? <Text style={featureStyles.formError}>{error}</Text> : null}
            <Button
              label={saving ? 'Saving…' : submitLabel}
              onPress={() => void submit()}
              disabled={saving}
              styles={styles}
              colors={colors}
            />
            <Pressable style={styles.cancelButton} onPress={onClose}>
              <Text style={styles.cancelText}>Cancel</Text>
            </Pressable>
          </View>
        </Animated.View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
