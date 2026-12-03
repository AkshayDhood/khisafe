import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useRef, useState } from 'react';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import type { EdgeInsets } from 'react-native-safe-area-context';
import type { DbClient } from '../../../core/database/connection/adapter';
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
};

const newDraft = (key: number): Draft => ({
  key,
  name: '',
  openingBalance: '',
  creditLimit: '',
  lastFourDigits: '',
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
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const nextKey = useRef(2);

  const update = (key: number, field: keyof Omit<Draft, 'key'>, value: string) => {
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
        await completeCreditCardOnboarding(db, drafts.map(parseOnboardingCreditCardEntry));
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
        contentContainerStyle={[
          styles.content,
          { paddingBottom: 24, gap: 14 },
        ]}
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

        {drafts.map((draft, index) => (
          <Card key={draft.key} styles={styles}>
            <View style={styles.rowBetween}>
              <Text style={styles.rowTitle}>Credit Card {index + 1}</Text>
              {drafts.length > 1 ? (
                <Pressable
                  style={styles.iconButton}
                  accessibilityRole="button"
                  accessibilityLabel={`Remove credit card ${index + 1}`}
                  onPress={() =>
                    setDrafts((current) => current.filter((item) => item.key !== draft.key))
                  }
                >
                  <MaterialCommunityIcons name="delete-outline" size={20} color={colors.danger} />
                </Pressable>
              ) : null}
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
          </Card>
        ))}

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
