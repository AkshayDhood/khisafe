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
import type { MutualFund } from '../../../shared/types/domain';
import { formatDisplayDate, parseDateInput, toLocalDateString } from '../../../shared/utils/dates';
import { formatPaise } from '../../../shared/utils/format';
import { parseRupeeInput } from '../../../shared/utils/money';
import { makeInvestmentStyles } from '../utils/investmentStyles';
import { FormInput } from './FixedDepositForm';

export default function MfValuationForm({
  fund,
  funds = [],
  colors,
  styles,
  featureStyles,
  onClose,
  onSave,
}: {
  fund?: MutualFund | null;
  funds?: MutualFund[];
  colors: Palette;
  styles: ReturnType<typeof makeStyles>;
  featureStyles: ReturnType<typeof makeInvestmentStyles>;
  onClose: () => void;
  onSave: (mfId: string, currentValuePaise: number, valuationDate: string) => Promise<void>;
}) {
  const [selectedFundId, setSelectedFundId] = useState(fund?.id ?? funds[0]?.id ?? '');
  const activeFund = fund ?? funds.find((f) => f.id === selectedFundId) ?? null;

  const [currentValue, setCurrentValue] = useState(
    activeFund ? (activeFund.currentValuePaise / 100).toFixed(2) : '',
  );
  const [valuationDate, setValuationDate] = useState(formatDisplayDate(toLocalDateString()));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inProgress = useRef(false);
  const insets = useSafeAreaInsets();
  const swipe = useSheetSwipe(onClose, true);

  const fundChoices = funds.map((f) => ({
    label: f.name,
    value: f.id,
  }));

  const save = async () => {
    if (inProgress.current) return;
    inProgress.current = true;
    setError(null);
    try {
      const targetFundId = activeFund?.id ?? selectedFundId;
      if (!targetFundId) {
        setError('Please select a mutual fund.');
        return;
      }
      const parsedAmount = parseRupeeInput(currentValue);
      if (parsedAmount < 0) {
        setError('Current value cannot be negative.');
        return;
      }
      const parsedDate = parseDateInput(valuationDate);
      if (!parsedDate) {
        setError('Valuation date is invalid.');
        return;
      }
      if (parsedDate > toLocalDateString()) {
        setError('Valuation date cannot be in the future.');
        return;
      }

      setSaving(true);
      await onSave(targetFundId, parsedAmount, parsedDate);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save valuation.');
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
                <Text style={styles.modalTitle}>Update Current Value</Text>
                <Text style={styles.smallMuted}>
                  {activeFund ? activeFund.name : 'Update portfolio valuation'}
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
            {!fund && fundChoices.length > 1 ? (
              <View>
                <Text style={featureStyles.formLabel}>Select Mutual Fund</Text>
                <ChoiceRow
                  choices={fundChoices}
                  selected={selectedFundId}
                  onSelect={(id) => {
                    setSelectedFundId(id);
                    const selected = funds.find((f) => f.id === id);
                    if (selected) {
                      setCurrentValue((selected.currentValuePaise / 100).toFixed(2));
                    }
                  }}
                  styles={styles}
                />
              </View>
            ) : null}

            {activeFund ? (
              <View style={[featureStyles.relatedDeposit, { marginBottom: 10 }]}>
                <Text style={featureStyles.relatedTitle}>Current Recorded Value</Text>
                <Text style={styles.smallMuted}>
                  {formatPaise(activeFund.currentValuePaise, false)}
                </Text>
              </View>
            ) : null}

            <FormInput
              label="Current Value (₹)"
              value={currentValue}
              onChangeText={setCurrentValue}
              placeholder="0.00"
              keyboardType="decimal-pad"
              colors={colors}
              styles={featureStyles}
            />

            <View>
              <Text style={featureStyles.formLabel}>Valuation Date</Text>
              <CalendarDateField
                value={valuationDate}
                onChange={setValuationDate}
                label="Valuation Date"
                allowFuture={false}
                allowClear={false}
                colors={colors}
                styles={styles}
              />
            </View>

            {error ? <Text style={featureStyles.formError}>{error}</Text> : null}

            <Button
              label={saving ? 'Saving…' : 'Save Valuation'}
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
