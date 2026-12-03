import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import type { EdgeInsets } from 'react-native-safe-area-context';
import type { DbClient } from '../../../core/database/connection/adapter';
import Button from '../../../shared/components/Button/Button';
import Card from '../../../shared/components/Card/Card';
import {
  PREDEFINED_INDIAN_BANKS,
  findPredefinedBankByCode,
} from '../../../shared/constants/indianBanks';
import type { Palette } from '../../../shared/theme/makeStyles';
import { makeStyles } from '../../../shared/theme/makeStyles';
import { formatPaise } from '../../../shared/utils/format';
import {
  completeBankAccountOnboarding,
  parseOptionalOpeningBalancePaise,
  skipBankAccountOnboarding,
  toggleBankSelection,
} from '../services/bankOnboardingService';

type OnboardingStep = 'select_banks' | 'opening_balances' | 'select_default';

export default function BankOnboardingScreen({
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
  const [step, setStep] = useState<OnboardingStep>('select_banks');
  const [selectedCodes, setSelectedCodes] = useState<string[]>([]);
  const [balanceInputs, setBalanceInputs] = useState<Record<string, string>>({});
  const [defaultCode, setDefaultCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);

  const selectedBanks = useMemo(
    () =>
      selectedCodes
        .map((code) => findPredefinedBankByCode(code))
        .filter((bank): bank is NonNullable<typeof bank> => Boolean(bank)),
    [selectedCodes],
  );

  const safeAreaInsetsStyle = !inTabNavigator
    ? {
        paddingTop: insets.top,
        paddingBottom: insets.bottom,
        paddingLeft: insets.left,
        paddingRight: insets.right,
      }
    : undefined;

  const handleSkip = async () => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const db = await openDatabase();
      await skipBankAccountOnboarding(db);
      await onComplete();
    } catch (cause) {
      console.warn('[onboarding] skip failed');
      setError(cause instanceof Error ? cause.message : 'Could not skip onboarding right now.');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const handleSubmitAccounts = async (chosenDefaultCode: string | null) => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const entries = selectedBanks.map((bank) => ({
        institutionCode: bank.institutionCode,
        openingBalancePaise: parseOptionalOpeningBalancePaise(
          balanceInputs[bank.institutionCode] ?? '',
        ),
      }));
      const db = await openDatabase();
      await completeBankAccountOnboarding(db, {
        entries,
        defaultInstitutionCode: chosenDefaultCode,
      });
      await onComplete();
    } catch (cause) {
      console.warn('[onboarding] submit failed');
      setError(cause instanceof Error ? cause.message : 'Could not save your bank accounts.');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const handleBalancesContinue = () => {
    setError(null);
    try {
      for (const bank of selectedBanks) {
        parseOptionalOpeningBalancePaise(balanceInputs[bank.institutionCode] ?? '');
      }
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Please enter valid non-negative balances.',
      );
      return;
    }

    if (selectedBanks.length === 1) {
      void handleSubmitAccounts(selectedBanks[0]!.institutionCode);
      return;
    }

    if (defaultCode && !selectedCodes.includes(defaultCode)) {
      setDefaultCode(null);
    }
    setStep('select_default');
  };

  return (
    <View style={[styles.appRoot, safeAreaInsetsStyle]}>
      <ScrollView
        contentContainerStyle={[
          styles.content,
          { paddingBottom: 24, gap: 14 },
        ]}
        keyboardShouldPersistTaps="handled"
      >
        {step === 'select_banks' && (
          <>
            <View style={{ gap: 6, marginTop: 8 }}>
              <Text style={styles.eyebrow}>WELCOME TO KHISAFE</Text>
              <Text style={styles.pageTitle}>Select your bank accounts</Text>
              <Text style={[styles.smallMuted, { fontSize: 13, lineHeight: 19 }]}>
                Choose the banks you use to track balances and spending. You can skip this and add
                accounts later in Settings.
              </Text>
            </View>

            <View style={{ gap: 10 }}>
              {PREDEFINED_INDIAN_BANKS.map((bank) => {
                const selected = selectedCodes.includes(bank.institutionCode);
                return (
                  <Pressable
                    key={bank.institutionCode}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: selected }}
                    accessibilityLabel={bank.institutionName}
                    disabled={submitting}
                    onPress={() => {
                      setError(null);
                      setSelectedCodes((current) =>
                        toggleBankSelection(current, bank.institutionCode),
                      );
                    }}
                    style={[
                      styles.card,
                      {
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        paddingVertical: 14,
                        borderColor: selected ? colors.accent : colors.border,
                        backgroundColor: selected ? colors.accentSoft : colors.surface,
                      },
                    ]}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1 }}>
                      <View
                        style={{
                          width: 38,
                          height: 38,
                          borderRadius: 12,
                          backgroundColor: selected ? colors.accent : colors.surfaceAlt,
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        <MaterialCommunityIcons
                          name="bank-outline"
                          size={20}
                          color={selected ? '#FFFFFF' : colors.accent}
                        />
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={[styles.rowTitle, { fontSize: 14 }]}>
                          {bank.institutionName}
                        </Text>
                        {bank.shortName !== bank.institutionName && (
                          <Text style={styles.smallMuted}>{bank.shortName}</Text>
                        )}
                      </View>
                    </View>
                    <MaterialCommunityIcons
                      name={selected ? 'check-circle' : 'circle-outline'}
                      size={22}
                      color={selected ? colors.accent : colors.muted}
                    />
                  </Pressable>
                );
              })}
            </View>

            {error ? <Text style={styles.errorText}>{error}</Text> : null}

            <View style={{ gap: 10, marginTop: 6 }}>
              <Button
                label={selectedCodes.length > 0 ? `Continue (${selectedCodes.length})` : 'Continue'}
                disabled={selectedCodes.length === 0 || submitting}
                onPress={() => {
                  setError(null);
                  setStep('opening_balances');
                }}
                styles={styles}
                colors={colors}
              />
              <Button
                label="Skip for now"
                secondary
                disabled={submitting}
                onPress={() => void handleSkip()}
                styles={styles}
                colors={colors}
              />
            </View>
          </>
        )}

        {step === 'opening_balances' && (
          <>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 4 }}>
              <Pressable
                style={styles.headerIcon}
                disabled={submitting}
                onPress={() => {
                  setError(null);
                  setStep('select_banks');
                }}
                accessibilityRole="button"
                accessibilityLabel="Back to bank selection"
              >
                <MaterialCommunityIcons name="arrow-left" size={22} color={colors.text} />
              </Pressable>
              <View style={{ flex: 1 }}>
                <Text style={styles.eyebrow}>
                  {selectedBanks.length > 1 ? 'STEP 2 OF 3' : 'STEP 2 OF 2'}
                </Text>
                <Text style={styles.pageTitle}>Opening balances</Text>
              </View>
            </View>

            <Text style={[styles.smallMuted, { fontSize: 13, lineHeight: 19 }]}>
              Optionally enter each account&apos;s current balance, or leave blank to start at{' '}
              {formatPaise(0)}.
            </Text>

            <View style={{ gap: 12 }}>
              {selectedBanks.map((bank) => {
                const rawValue = balanceInputs[bank.institutionCode] ?? '';
                let previewText = formatPaise(0);
                let fieldError: string | null = null;
                try {
                  previewText = formatPaise(parseOptionalOpeningBalancePaise(rawValue));
                } catch (cause) {
                  fieldError =
                    cause instanceof Error ? cause.message : 'Enter a valid opening balance';
                }

                return (
                  <Card key={bank.institutionCode} styles={styles}>
                    <View style={{ gap: 8 }}>
                      <View style={styles.rowBetween}>
                        <Text style={[styles.rowTitle, { fontSize: 14 }]}>
                          {bank.institutionName}
                        </Text>
                        <Text style={styles.smallMuted}>{previewText}</Text>
                      </View>
                      <TextInput
                        value={rawValue}
                        onChangeText={(text) => {
                          setError(null);
                          setBalanceInputs((prev) => ({
                            ...prev,
                            [bank.institutionCode]: text,
                          }));
                        }}
                        placeholder="0"
                        placeholderTextColor={colors.muted}
                        keyboardType="decimal-pad"
                        editable={!submitting}
                        accessibilityLabel={`${bank.institutionName} opening balance`}
                        style={[
                          styles.textInput,
                          fieldError ? { borderColor: colors.danger } : null,
                        ]}
                      />
                      {fieldError ? (
                        <Text style={[styles.errorText, { textAlign: 'left', fontSize: 12 }]}>
                          {fieldError}
                        </Text>
                      ) : null}
                    </View>
                  </Card>
                );
              })}
            </View>

            {error ? <Text style={styles.errorText}>{error}</Text> : null}

            <View style={{ gap: 10, marginTop: 6 }}>
              <Button
                label={selectedBanks.length === 1 ? 'Finish setup' : 'Continue'}
                disabled={submitting}
                onPress={handleBalancesContinue}
                styles={styles}
                colors={colors}
              />
              <Button
                label="Back to banks"
                secondary
                disabled={submitting}
                onPress={() => {
                  setError(null);
                  setStep('select_banks');
                }}
                styles={styles}
                colors={colors}
              />
            </View>
          </>
        )}

        {step === 'select_default' && (
          <>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 4 }}>
              <Pressable
                style={styles.headerIcon}
                disabled={submitting}
                onPress={() => {
                  setError(null);
                  setStep('opening_balances');
                }}
                accessibilityRole="button"
                accessibilityLabel="Back to opening balances"
              >
                <MaterialCommunityIcons name="arrow-left" size={22} color={colors.text} />
              </Pressable>
              <View style={{ flex: 1 }}>
                <Text style={styles.eyebrow}>STEP 3 OF 3</Text>
                <Text style={styles.pageTitle}>Default account</Text>
              </View>
            </View>

            <Text style={[styles.smallMuted, { fontSize: 13, lineHeight: 19 }]}>
              Choose which bank account should be used as your default for new transactions.
            </Text>

            <View style={{ gap: 10 }}>
              {selectedBanks.map((bank) => {
                const selected = defaultCode === bank.institutionCode;
                const balancePaise = parseOptionalOpeningBalancePaise(
                  balanceInputs[bank.institutionCode] ?? '',
                );
                return (
                  <Pressable
                    key={bank.institutionCode}
                    accessibilityRole="radio"
                    accessibilityState={{ selected }}
                    accessibilityLabel={bank.institutionName}
                    disabled={submitting}
                    onPress={() => {
                      setError(null);
                      setDefaultCode(bank.institutionCode);
                    }}
                    style={[
                      styles.card,
                      {
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        paddingVertical: 14,
                        borderColor: selected ? colors.accent : colors.border,
                        backgroundColor: selected ? colors.accentSoft : colors.surface,
                      },
                    ]}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.rowTitle, { fontSize: 14 }]}>
                        {bank.institutionName}
                      </Text>
                      <Text style={styles.smallMuted}>
                        Opening balance: {formatPaise(balancePaise)}
                      </Text>
                    </View>
                    <MaterialCommunityIcons
                      name={selected ? 'radiobox-marked' : 'radiobox-blank'}
                      size={22}
                      color={selected ? colors.accent : colors.muted}
                    />
                  </Pressable>
                );
              })}
            </View>

            {error ? <Text style={styles.errorText}>{error}</Text> : null}

            <View style={{ gap: 10, marginTop: 6 }}>
              <Button
                label="Finish setup"
                disabled={!defaultCode || submitting}
                onPress={() => void handleSubmitAccounts(defaultCode)}
                styles={styles}
                colors={colors}
              />
              <Button
                label="Back"
                secondary
                disabled={submitting}
                onPress={() => {
                  setError(null);
                  setStep('opening_balances');
                }}
                styles={styles}
                colors={colors}
              />
            </View>
          </>
        )}
      </ScrollView>
    </View>
  );
}
