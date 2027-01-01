import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  Animated,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { Choice, FormField, FormRequest } from '../../../shared/types/appTypes';
import type { AccountType, PaymentMethod, TransactionType } from '../../../shared/types/domain';
import type { Palette } from '../../../shared/theme/makeStyles';
import { makeStyles } from '../../../shared/theme/makeStyles';
import { resolveAccountForPaymentMethod } from '../../../features/transactions/utils/transactionDefaults';
import { isAccountCompatibleWithPaymentMethod } from '../../../shared/utils/validation';
import { categoryColorSwatchStyle } from '../../../features/transactions/utils/categoryColorPresentation';
import Button from '../../../shared/components/Button/Button';
import CalendarDateField from '../CalendarDateField/CalendarDateField';
import Chip from '../../../shared/components/Chip/Chip';
import NumericSelector from '../NumericSelector/NumericSelector';
import RefundExpensePicker, {
  type RefundExpenseCache,
} from '../RefundExpensePicker/RefundExpensePicker';
import TimePickerField from '../TimePickerField/TimePickerField';
import TransactionDateTimeField from '../TransactionDateTimeField/TransactionDateTimeField';
import { useSheetSwipe } from '../../../shared/theme/useSheetSwipe';
import type { RefundableExpenseItem } from '../../../core/database/repositories/transactions';
import { iconForCategory } from '../../../shared/presentation';
import { transactionAccountFieldLabel } from '../../../features/transactions/utils/transactionFilters';

export default function FormSheet({
  request,
  colors,
  styles,
  onClose,
}: {
  request: FormRequest;
  colors: Palette;
  styles: ReturnType<typeof makeStyles>;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const [values, setValues] = useState<Record<string, string>>(request.initialValues ?? {});
  const [saving, setSaving] = useState(false);
  const [hasEdited, setHasEdited] = useState(false);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const [selectedRefundExpense, setSelectedRefundExpense] = useState<RefundableExpenseItem | null>(
    () => request.refundPicker?.initialSelectedExpense ?? null,
  );
  const refundCacheRef = useRef<RefundExpenseCache>({
    loaded: false,
    items: [],
    hasMore: false,
  });
  const submissionInProgress = useRef(false);
  const discardConfirmOpenRef = useRef(false);
  const handleRequestClose = useCallback(
    (source: 'backdrop' | 'swipe' | 'button' = 'button') => {
      if (saving || submissionInProgress.current) return;
      if (!hasEdited) {
        onClose();
        return;
      }
      if (source === 'backdrop') return;
      if (discardConfirmOpenRef.current) return;
      discardConfirmOpenRef.current = true;
      Alert.alert(
        'Discard changes?',
        'You have unsaved changes. Are you sure you want to close without saving?',
        [
          {
            text: 'Keep editing',
            style: 'cancel',
            onPress: () => {
              discardConfirmOpenRef.current = false;
            },
          },
          {
            text: 'Discard',
            style: 'destructive',
            onPress: () => {
              discardConfirmOpenRef.current = false;
              onClose();
            },
          },
        ],
        {
          cancelable: true,
          onDismiss: () => {
            discardConfirmOpenRef.current = false;
          },
        },
      );
    },
    [hasEdited, onClose, saving],
  );
  const swipe = useSheetSwipe(() => handleRequestClose('swipe'));
  const selectedType = values.type ?? request.initialValues?.type ?? 'expense';
  const paymentMethodRequired =
    selectedType === 'income' || selectedType === 'expense' || selectedType === 'refund';
  const validationError = request.validate?.(values) ?? null;
  const secondaryValidationError = request.validateSecondary?.(values) ?? null;
  const updateValue = (key: string, value: string) => {
    setHasEdited(true);
    const sanitized = /amount|rate|paise|price|rupee|limit|balance/i.test(key)
      ? value.replace(/,/g, '.')
      : value;
    setValues((current) => ({ ...current, [key]: sanitized }));
  };
  const visibleFields = request.fields.filter((field) => {
    if (field.isVisible && !field.isVisible(values)) {
      return false;
    }
    if (field.key === 'reminderDaysBefore') {
      return values.reminderEnabled !== '0' && values.reminderEnabled !== 'false';
    }
    if (request.transactionForm) {
      if (field.key === 'categoryId')
        return (
          selectedType === 'income' ||
          selectedType === 'expense' ||
          (selectedType === 'refund' && !values.linkedTransactionId)
        );
      if (field.key === 'localTime') return false;
      if (field.key === 'linkedTransactionId') return selectedType === 'refund';
      if (field.key === 'counterpartyAccountId')
        return selectedType === 'transfer' || selectedType === 'credit_card_payment';
      if (field.key === 'paymentMethod') return paymentMethodRequired;
    }
    return true;
  });
  useEffect(() => {
    if (focusedKey !== null && !visibleFields.some((field) => field.key === focusedKey)) {
      setFocusedKey(null);
    }
  }, [focusedKey, visibleFields]);
  const optionsFor = (field: FormField): Choice[] => {
    const options = field.options ?? [];
    if (request.transactionForm && field.key === 'categoryId') {
      const expectedKind = selectedType === 'income' ? 'income' : 'expense';
      return options.filter((option) => !option.type || option.type === expectedKind);
    }
    if (request.transactionForm && field.key === 'paymentMethod' && selectedType === 'income') {
      return options.filter((option) => option.value !== 'credit_card');
    }
    if (field.key === 'accountId') {
      if (
        request.transactionForm &&
        (selectedType === 'income' || selectedType === 'expense' || selectedType === 'refund')
      ) {
        return options.filter((option) =>
          isAccountCompatibleWithPaymentMethod(
            option.type as AccountType,
            values.paymentMethod as PaymentMethod,
            selectedType as TransactionType,
          ),
        );
      }
      if (request.pendingTransactionForm && selectedType === 'income') {
        return options.filter((option) => option.type !== 'credit_card');
      }
      return options.filter((option) =>
        selectedType === 'transfer' || selectedType === 'credit_card_payment'
          ? option.type !== 'credit_card'
          : true,
      );
    }
    if (field.key === 'counterpartyAccountId') {
      return options.filter((option) =>
        selectedType === 'credit_card_payment'
          ? option.type === 'credit_card'
          : option.type !== 'credit_card',
      );
    }
    return options;
  };
  const chooseOption = (field: FormField, option: Choice) => {
    setHasEdited(true);
    setValues((current) => {
      if (field.key === 'paymentMethod' && request.transactionForm && request.accountSelection) {
        const nextMethod = option.value as PaymentMethod;
        const nextAccountId = resolveAccountForPaymentMethod({
          accounts: request.accountSelection.accounts,
          transactionType: (current.type ?? selectedType) as TransactionType,
          paymentMethod: nextMethod,
          defaultAccountId: request.accountSelection.defaultAccountId,
          defaultCreditCardId: request.accountSelection.defaultCreditCardId,
          lastUsedAccountsByPaymentMethod: request.accountSelection.lastUsedAccountsByPaymentMethod,
        });
        return {
          ...current,
          paymentMethod: option.value,
          accountId: nextAccountId,
        };
      }
      if (field.key !== 'type') return { ...current, [field.key]: option.value };
      const nextType = option.value as TransactionType;
      const requireExplicitPendingSelections =
        request.pendingTransactionForm && request.requireExplicitPendingSelections === true;
      const categoryKind = nextType === 'income' ? 'income' : 'expense';
      const firstCategory = request.fields
        .find((item) => item.key === 'categoryId')
        ?.options?.find((candidate) => candidate.type === categoryKind)?.value;
      let nextPaymentMethod: PaymentMethod | '';
      if (requireExplicitPendingSelections) {
        const nextTypeRequiresPaymentMethod =
          nextType === 'income' || nextType === 'expense' || nextType === 'refund';
        nextPaymentMethod =
          nextTypeRequiresPaymentMethod &&
          !(nextType === 'income' && current.paymentMethod === 'credit_card')
            ? ((current.paymentMethod || '') as PaymentMethod | '')
            : '';
      } else if (nextType === 'income' && current.paymentMethod === 'credit_card') {
        nextPaymentMethod = 'upi';
      } else {
        nextPaymentMethod = (current.paymentMethod || 'upi') as PaymentMethod;
      }
      const firstAsset = request.fields
        .find((item) => item.key === 'accountId')
        ?.options?.find(
          (candidate) => candidate.type === 'cash' || candidate.type === 'bank',
        )?.value;
      const resolvedAccountId = requireExplicitPendingSelections
        ? current.accountId || ''
        : request.accountSelection
          ? resolveAccountForPaymentMethod({
              accounts: request.accountSelection.accounts,
              transactionType: nextType,
              paymentMethod: nextPaymentMethod as PaymentMethod,
              defaultAccountId: request.accountSelection.defaultAccountId,
              defaultCreditCardId: request.accountSelection.defaultCreditCardId,
              lastUsedAccountsByPaymentMethod:
                request.accountSelection.lastUsedAccountsByPaymentMethod,
            })
          : (firstAsset ?? current.accountId ?? '');
      const cardOptions = request.fields
        .find((item) => item.key === 'counterpartyAccountId')
        ?.options?.filter((candidate) => candidate.type === 'credit_card');
      const preferredCard = requireExplicitPendingSelections
        ? undefined
        : ((request.accountSelection?.defaultCreditCardId
            ? cardOptions?.find(
                (candidate) => candidate.value === request.accountSelection?.defaultCreditCardId,
              )?.value
            : undefined) ?? cardOptions?.[0]?.value);
      return {
        ...current,
        type: option.value,
        categoryId: firstCategory ?? '',
        linkedTransactionId:
          nextType === 'refund'
            ? current.linkedTransactionId || selectedRefundExpense?.id || ''
            : '',
        paymentMethod: nextPaymentMethod,
        accountId: resolvedAccountId,
        counterpartyAccountId: nextType === 'credit_card_payment' ? (preferredCard ?? '') : '',
      };
    });
  };
  const submit = async () => {
    if (saving || submissionInProgress.current) return;
    if (validationError) {
      Alert.alert('Check your details', validationError);
      return;
    }
    submissionInProgress.current = true;
    setSaving(true);
    try {
      await request.onSubmit(values);
      onClose();
    } catch (cause) {
      Alert.alert(
        'Check your details',
        cause instanceof Error ? cause.message : 'Please review the form',
      );
    } finally {
      submissionInProgress.current = false;
      setSaving(false);
    }
  };
  const runSecondaryAction = async () => {
    if (saving || submissionInProgress.current || !request.onSecondaryAction) return;
    if (secondaryValidationError) {
      Alert.alert('Check your details', secondaryValidationError);
      return;
    }
    submissionInProgress.current = true;
    setSaving(true);
    try {
      await request.onSecondaryAction(values);
      onClose();
    } catch (cause) {
      Alert.alert(
        'Could not settle loan',
        cause instanceof Error ? cause.message : 'Please review the repayment details',
      );
    } finally {
      submissionInProgress.current = false;
      setSaving(false);
    }
  };
  return (
    <Modal
      visible
      animationType="slide"
      transparent
      onRequestClose={() => handleRequestClose('button')}
    >
      <KeyboardAvoidingView
        style={styles.modalBackdrop}
        behavior={Platform.OS === 'android' ? 'height' : 'padding'}
      >
        <Pressable
          style={{ flex: 1 }}
          disabled={hasEdited || saving}
          accessible={!hasEdited && !saving}
          accessibilityRole={hasEdited || saving ? undefined : 'button'}
          accessibilityLabel={hasEdited || saving ? undefined : 'Close dialog'}
          onPress={() => handleRequestClose('backdrop')}
        />
        <Animated.View
          style={[styles.formSheet, swipe.sheetStyle, { paddingBottom: insets.bottom }]}
        >
          <View {...swipe.panHandlers}>
            <View style={styles.modalHandle} />
            <View style={styles.modalHeader}>
              <View style={styles.flex}>
                <Text style={styles.modalTitle}>{request.title}</Text>
                {request.description ? (
                  <Text style={styles.smallMuted}>{request.description}</Text>
                ) : null}
              </View>
              <Pressable
                style={styles.iconButton}
                disabled={saving}
                onPress={() => handleRequestClose('button')}
                accessibilityRole="button"
                accessibilityState={{ disabled: saving }}
                accessibilityLabel="Close"
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <MaterialCommunityIcons name="close" size={23} color={colors.muted} />
              </Pressable>
            </View>
          </View>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.formContent}
          >
            {visibleFields.map((field) => (
              <View key={field.key}>
                {field.isToggle ? (
                  <View
                    style={[
                      styles.rowBetween,
                      {
                        paddingVertical: 10,
                        marginBottom: 6,
                        borderBottomWidth: 1,
                        borderColor: colors.border,
                      },
                    ]}
                  >
                    <View style={{ flex: 1, paddingRight: 12 }}>
                      <Text style={styles.formLabel}>{field.label}</Text>
                      {field.placeholder ? (
                        <Text style={styles.smallMuted}>{field.placeholder}</Text>
                      ) : null}
                    </View>
                    <Switch
                      value={values[field.key] === '1' || values[field.key] === 'true'}
                      onValueChange={(val) => updateValue(field.key, val ? '1' : '0')}
                      trackColor={{ false: colors.border, true: colors.accent }}
                      thumbColor={colors.onAccent}
                    />
                  </View>
                ) : (
                  <>
                    <Text style={styles.formLabel}>
                      {field.key === 'accountId' || field.key === 'counterpartyAccountId'
                        ? transactionAccountFieldLabel(selectedType, field.key)
                        : field.label}
                    </Text>
                    {field.key === 'linkedTransactionId' && request.refundPicker ? (
                      <RefundExpensePicker
                        selectedExpenseId={values.linkedTransactionId ?? ''}
                        selectedExpense={selectedRefundExpense}
                        categoryNames={request.refundPicker.categoryNames}
                        loadExpenses={request.refundPicker.loadExpenses}
                        cacheRef={refundCacheRef}
                        onSelect={(expense) => {
                          setHasEdited(true);
                          setSelectedRefundExpense(expense);
                          setValues((current) => ({
                            ...current,
                            linkedTransactionId: expense?.id ?? '',
                            ...(expense?.categoryId ? { categoryId: expense.categoryId } : {}),
                          }));
                        }}
                        colors={colors}
                        styles={styles}
                      />
                    ) : field.options ? (
                      <ScrollView
                        horizontal
                        showsHorizontalScrollIndicator={false}
                        contentContainerStyle={styles.choiceRow}
                      >
                        {optionsFor(field).map((option) =>
                          field.key === 'color' ? (
                            <Pressable
                              key={option.value}
                              accessibilityRole="button"
                              accessibilityLabel={`Color ${option.value}`}
                              accessibilityState={{ selected: values[field.key] === option.value }}
                              onPress={() => chooseOption(field, option)}
                              style={{
                                width: 32,
                                height: 32,
                                borderRadius: 16,
                                borderWidth: 3,
                                ...categoryColorSwatchStyle(
                                  option.value,
                                  values[field.key] === option.value,
                                  colors.accent,
                                  colors.border,
                                ),
                              }}
                            />
                          ) : field.key === 'icon' ? (
                            <Pressable
                              key={option.value}
                              accessibilityRole="button"
                              accessibilityLabel={`Icon ${option.value}`}
                              accessibilityState={{ selected: values[field.key] === option.value }}
                              onPress={() => chooseOption(field, option)}
                              style={{
                                width: 38,
                                height: 38,
                                alignItems: 'center',
                                justifyContent: 'center',
                                borderRadius: 12,
                                borderWidth: 1,
                                borderColor:
                                  values[field.key] === option.value
                                    ? colors.accentFill
                                    : colors.border,
                                backgroundColor:
                                  values[field.key] === option.value
                                    ? colors.accentFill
                                    : colors.surfaceAlt,
                              }}
                            >
                              <MaterialCommunityIcons
                                name={iconForCategory(option.value)}
                                size={19}
                                color={
                                  values[field.key] === option.value ? colors.onAccent : colors.text
                                }
                              />
                            </Pressable>
                          ) : (
                            <Chip
                              key={option.value}
                              label={option.label}
                              selected={values[field.key] === option.value}
                              onPress={() => chooseOption(field, option)}
                              styles={styles}
                            />
                          ),
                        )}
                      </ScrollView>
                    ) : /date/i.test(field.key) ? (
                      field.key === 'localDate' ? (
                        <TransactionDateTimeField
                          date={values.localDate ?? ''}
                          time={values.localTime ?? ''}
                          onDateChange={(value) => updateValue('localDate', value)}
                          onTimeChange={(value) => updateValue('localTime', value)}
                          colors={colors}
                          styles={styles}
                        />
                      ) : (
                        <CalendarDateField
                          value={values[field.key] ?? ''}
                          onChange={(value) => updateValue(field.key, value)}
                          label={field.placeholder ?? field.label}
                          allowFuture={
                            field.allowFuture ??
                            (field.key === 'dueDate' ||
                              field.key === 'nextDueDate' ||
                              field.key === 'birthDate')
                          }
                          minDate={field.minDate?.(values)}
                          colors={colors}
                          styles={styles}
                        />
                      )
                    ) : field.isTime ? (
                      <TimePickerField
                        value={values[field.key] ?? '09:00'}
                        onChange={(value) => updateValue(field.key, value)}
                        colors={colors}
                        styles={styles}
                      />
                    ) : field.numericRange ? (
                      <NumericSelector
                        value={values[field.key] ?? ''}
                        onChange={(value) => updateValue(field.key, value)}
                        min={field.numericRange.min}
                        max={field.numericRange.max}
                        label={field.label}
                        unitLabel={field.numericRange.unitLabel}
                        colors={colors}
                        styles={styles}
                      />
                    ) : (
                      <TextInput
                        style={[
                          styles.textInput,
                          request.transactionForm &&
                            field.key === 'amount' && {
                              minHeight: 54,
                              fontSize: 22,
                              fontWeight: '800',
                              letterSpacing: -0.3,
                            },
                          field.multiline && styles.multilineInput,
                          focusedKey === field.key && { borderColor: colors.accent },
                        ]}
                        placeholder={field.placeholder}
                        placeholderTextColor={colors.muted}
                        value={values[field.key] ?? ''}
                        onChangeText={(text) => updateValue(field.key, text)}
                        onFocus={() => setFocusedKey(field.key)}
                        onBlur={() =>
                          setFocusedKey((current) => (current === field.key ? null : current))
                        }
                        keyboardType={
                          field.keyboardType ??
                          (/amount|rate|paise|price|rupee|limit|balance/i.test(field.key)
                            ? 'decimal-pad'
                            : undefined)
                        }
                        multiline={field.multiline}
                        secureTextEntry={field.secureTextEntry}
                        accessibilityLabel={field.label}
                        autoCapitalize={
                          field.secureTextEntry ||
                          field.key.includes('Date') ||
                          field.key.includes('date')
                            ? 'none'
                            : 'sentences'
                        }
                      />
                    )}
                  </>
                )}
              </View>
            ))}
            {hasEdited && validationError ? (
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 6,
                  paddingHorizontal: 12,
                  paddingVertical: 8,
                  borderRadius: 10,
                  backgroundColor: colors.dangerSoft,
                  marginTop: 4,
                }}
              >
                <MaterialCommunityIcons
                  name="alert-circle-outline"
                  size={16}
                  color={colors.danger}
                />
                <Text style={[styles.smallMuted, { color: colors.danger, marginTop: 0, flex: 1 }]}>
                  {validationError}
                </Text>
              </View>
            ) : null}
            <Button
              label={saving ? 'Saving…' : (request.submitLabel ?? 'Save')}
              onPress={() => void submit()}
              disabled={saving || Boolean(validationError)}
              styles={styles}
              colors={colors}
            />
            {request.secondaryActionLabel && request.onSecondaryAction ? (
              <>
                {hasEdited && secondaryValidationError ? (
                  <View
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 6,
                      paddingHorizontal: 12,
                      paddingVertical: 8,
                      borderRadius: 10,
                      backgroundColor: colors.dangerSoft,
                      marginTop: 4,
                    }}
                  >
                    <MaterialCommunityIcons
                      name="alert-circle-outline"
                      size={16}
                      color={colors.danger}
                    />
                    <Text
                      style={[styles.smallMuted, { color: colors.danger, marginTop: 0, flex: 1 }]}
                    >
                      {secondaryValidationError}
                    </Text>
                  </View>
                ) : null}
                <Button
                  label={request.secondaryActionLabel}
                  secondary
                  onPress={() => void runSecondaryAction()}
                  disabled={saving || Boolean(secondaryValidationError)}
                  styles={styles}
                  colors={colors}
                />
              </>
            ) : null}
            <Pressable
              style={[styles.cancelButton, saving && { opacity: 0.55 }]}
              disabled={saving}
              onPress={() => handleRequestClose('button')}
              accessibilityRole="button"
              accessibilityState={{ disabled: saving }}
              accessibilityLabel="Cancel"
              hitSlop={{ top: 6, bottom: 6, left: 12, right: 12 }}
            >
              <Text style={styles.cancelText}>Cancel</Text>
            </Pressable>
          </ScrollView>
        </Animated.View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
