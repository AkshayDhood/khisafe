import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useRef, useState } from 'react';
import { Pressable, ScrollView, Switch, Text, TextInput, View } from 'react-native';
import type { EdgeInsets } from 'react-native-safe-area-context';
import type { DbClient } from '../../../core/database/connection/adapter';
import NumericSelector from '../../../app/components/NumericSelector/NumericSelector';
import Button from '../../../shared/components/Button/Button';
import Card from '../../../shared/components/Card/Card';
import type { Palette } from '../../../shared/theme/makeStyles';
import { makeStyles } from '../../../shared/theme/makeStyles';
import {
  completeCreditCardOnboarding,
  parseOnboardingCreditCardEntry,
  skipCreditCardOnboarding,
} from '../services/creditCardOnboardingService';

type Draft = {
  key: number;
  name: string;
  openingBalance: string;
  creditLimit: string;
  lastFourDigits: string;
  billingCycleClosingDay: string;
  paymentDueDay: string;
  advanceReminderEnabled: boolean;
  reminderDaysBefore: string;
  dueDateReminderEnabled: boolean;
};

const newDraft = (key: number): Draft => ({
  key,
  name: '',
  openingBalance: '',
  creditLimit: '',
  lastFourDigits: '',
  billingCycleClosingDay: '',
  paymentDueDay: '',
  advanceReminderEnabled: false,
  reminderDaysBefore: '3',
  dueDateReminderEnabled: false,
});

export default function CreditCardOnboardingScreen({
  colors,
  styles,
  insets,
  inTabNavigator,
  openDatabase,
  onComplete,
}: {
  colors: Palette;
  styles: ReturnType<typeof makeStyles>;
  insets: EdgeInsets;
  inTabNavigator: boolean;
  openDatabase: () => Promise<DbClient>;
  onComplete: () => Promise<void>;
}) {
  const [drafts, setDrafts] = useState<Draft[]>([newDraft(1)]);
  const [defaultDraftKey, setDefaultDraftKey] = useState<number>(1);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const nextKey = useRef(2);

  const update = <K extends keyof Omit<Draft, 'key'>>(key: number, field: K, value: Draft[K]) => {
    setError(null);
    setDrafts((current) =>
      current.map((draft) => (draft.key === key ? { ...draft, [field]: value } : draft)),
    );
  };

  const submit = async (skip: boolean) => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const db = await openDatabase();
      if (skip) {
        await skipCreditCardOnboarding(db);
      } else {
        const defaultIdx = Math.max(
          0,
          drafts.findIndex((draft) => draft.key === defaultDraftKey),
        );
        await completeCreditCardOnboarding(
          db,
          drafts.map(parseOnboardingCreditCardEntry),
          defaultIdx,
        );
      }
      await onComplete();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save your credit cards.');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const safeAreaInsetsStyle = !inTabNavigator
    ? {
        paddingTop: insets.top + 12,
        paddingBottom: insets.bottom,
        paddingLeft: insets.left + 24,
        paddingRight: insets.right + 24,
      }
    : undefined;

  return (
    <View style={[styles.appRoot, safeAreaInsetsStyle]}>
      <ScrollView
        contentContainerStyle={[styles.content, { paddingBottom: 24, gap: 14 }]}
        keyboardShouldPersistTaps="handled"
      >
        <View style={{ gap: 6 }}>
          <Text style={styles.eyebrow}>SETUP · CREDIT CARDS</Text>
          <Text style={styles.pageTitle}>Add your credit cards</Text>
          <Text style={[styles.smallMuted, { fontSize: 13, lineHeight: 19 }]}>
            Add only the cards you use. You can skip to create one generic Credit Card, or manage
            cards later in Settings.
          </Text>
        </View>

        {drafts.map((draft, index) => {
          const isDefault = drafts.length === 1 || draft.key === defaultDraftKey;
          return (
            <Card key={draft.key} styles={styles}>
              <View style={styles.rowBetween}>
                <Text style={styles.rowTitle}>Credit Card {index + 1}</Text>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Pressable
                    accessibilityRole="radio"
                    accessibilityState={{ selected: isDefault }}
                    accessibilityLabel={`Set credit card ${index + 1} as default`}
                    onPress={() => setDefaultDraftKey(draft.key)}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 4,
                      paddingHorizontal: 10,
                      paddingVertical: 4,
                      borderRadius: 12,
                      backgroundColor: isDefault ? colors.accentSoft : colors.surfaceAlt,
                    }}
                  >
                    <MaterialCommunityIcons
                      name={isDefault ? 'check-circle' : 'circle-outline'}
                      size={16}
                      color={isDefault ? colors.accent : colors.muted}
                    />
                    <Text
                      style={{
                        fontSize: 12,
                        fontWeight: '700',
                        color: isDefault ? colors.accent : colors.muted,
                      }}
                    >
                      {isDefault ? 'Default' : 'Set default'}
                    </Text>
                  </Pressable>
                  {drafts.length > 1 ? (
                    <Pressable
                      style={styles.iconButton}
                      accessibilityRole="button"
                      accessibilityLabel={`Remove credit card ${index + 1}`}
                      onPress={() =>
                        setDrafts((current) => {
                          const remaining = current.filter((item) => item.key !== draft.key);
                          if (draft.key === defaultDraftKey && remaining.length > 0) {
                            setDefaultDraftKey(remaining[0]!.key);
                          }
                          return remaining;
                        })
                      }
                    >
                      <MaterialCommunityIcons
                        name="delete-outline"
                        size={20}
                        color={colors.danger}
                      />
                    </Pressable>
                  ) : null}
                </View>
              </View>
              <Text style={styles.formLabel}>Card name</Text>
              <TextInput
                style={styles.textInput}
                value={draft.name}
                onChangeText={(value) => update(draft.key, 'name', value)}
                placeholder="e.g. HDFC Regalia"
                placeholderTextColor={colors.muted}
              />
              <Text style={styles.formLabel}>Opening balance (₹)</Text>
              <TextInput
                style={styles.textInput}
                value={draft.openingBalance}
                onChangeText={(value) => update(draft.key, 'openingBalance', value)}
                placeholder="0.00"
                placeholderTextColor={colors.muted}
                keyboardType="decimal-pad"
              />
              <Text style={styles.formLabel}>Credit limit (₹, optional)</Text>
              <TextInput
                style={styles.textInput}
                value={draft.creditLimit}
                onChangeText={(value) => update(draft.key, 'creditLimit', value)}
                placeholder="0.00"
                placeholderTextColor={colors.muted}
                keyboardType="decimal-pad"
              />
              <Text style={styles.formLabel}>Last 4 digits (optional)</Text>
              <TextInput
                style={styles.textInput}
                value={draft.lastFourDigits}
                onChangeText={(value) => update(draft.key, 'lastFourDigits', value)}
                placeholder="1234"
                placeholderTextColor={colors.muted}
                keyboardType="numeric"
                maxLength={4}
              />
              <Text style={styles.formLabel}>Statement closing day (optional, 1–31)</Text>
              <NumericSelector
                value={draft.billingCycleClosingDay}
                onChange={(value) => update(draft.key, 'billingCycleClosingDay', value)}
                min={1}
                max={31}
                label="Statement closing day"
                unitLabel="of month"
                colors={colors}
                styles={styles}
              />
              <Text style={styles.formLabel}>Payment due day (optional, 1–31)</Text>
              <NumericSelector
                value={draft.paymentDueDay}
                onChange={(value) => update(draft.key, 'paymentDueDay', value)}
                min={1}
                max={31}
                label="Payment due day"
                unitLabel="of month"
                colors={colors}
                styles={styles}
              />
              <View
                style={[
                  styles.rowBetween,
                  {
                    paddingVertical: 10,
                    marginTop: 6,
                    borderBottomWidth: 1,
                    borderColor: colors.border,
                  },
                ]}
              >
                <View style={{ flex: 1, paddingRight: 12 }}>
                  <Text style={styles.formLabel}>Advance payment reminder</Text>
                  <Text style={styles.smallMuted}>Notify before the payment due day</Text>
                </View>
                <Switch
                  value={draft.advanceReminderEnabled}
                  onValueChange={(value) => update(draft.key, 'advanceReminderEnabled', value)}
                  trackColor={{ false: colors.border, true: colors.accent }}
                  thumbColor={colors.onAccent}
                />
              </View>
              {draft.advanceReminderEnabled ? (
                <>
                  <Text style={styles.formLabel}>Days before due day (1–7)</Text>
                  <NumericSelector
                    value={draft.reminderDaysBefore}
                    onChange={(value) => update(draft.key, 'reminderDaysBefore', value)}
                    min={1}
                    max={7}
                    label="Days before due day"
                    unitLabel="days before"
                    colors={colors}
                    styles={styles}
                  />
                </>
              ) : null}
              <View style={[styles.rowBetween, { paddingVertical: 10 }]}>
                <View style={{ flex: 1, paddingRight: 12 }}>
                  <Text style={styles.formLabel}>Payment due-date reminder</Text>
                  <Text style={styles.smallMuted}>Notify on the actual payment due day</Text>
                </View>
                <Switch
                  value={draft.dueDateReminderEnabled}
                  onValueChange={(value) => update(draft.key, 'dueDateReminderEnabled', value)}
                  trackColor={{ false: colors.border, true: colors.accent }}
                  thumbColor={colors.onAccent}
                />
              </View>
            </Card>
          );
        })}

        <Button
          label="＋ Add another card"
          secondary
          onPress={() => setDrafts((current) => [...current, newDraft(nextKey.current++)])}
          styles={styles}
          colors={colors}
        />
        {error ? <Text style={styles.errorText}>{error}</Text> : null}
        <Button
          label={submitting ? 'Saving…' : 'Finish card setup'}
          disabled={submitting}
          onPress={() => void submit(false)}
          styles={styles}
          colors={colors}
        />
        <Button
          label="Skip for now"
          secondary
          disabled={submitting}
          onPress={() => void submit(true)}
          styles={styles}
          colors={colors}
        />
      </ScrollView>
    </View>
  );
}
