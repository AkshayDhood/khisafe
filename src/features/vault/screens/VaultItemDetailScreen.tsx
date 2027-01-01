import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useEffect, useRef, useState } from 'react';
import { AppState, Pressable, ScrollView, Text, View } from 'react-native';
import { showAppAlert } from '../../../shared/components/AppDialog';
import Card from '../../../shared/components/Card/Card';
import { getDatabase } from '../../../core/database/connection/expoClient';
import { decryptPassword, getEncryptedVaultPassword } from '../../../core/vault';
import type { Palette, makeStyles } from '../../../shared/theme/makeStyles';
import type { makeInvestmentStyles } from '../../investments/utils/investmentStyles';
import type { VaultItemWithDetails } from './VaultHomeScreen';
import { formatDisplayDate, formatLocalTime12, parseDateInput } from '../../../shared/utils/dates';
import { useLocalBackHandler } from '../../../navigation/AppBackHandler';
import Button from '../../../shared/components/Button/Button';
import StickyScreenHeader from '../../../shared/components/StickyScreenHeader/StickyScreenHeader';
import { reminderStatus } from '../services/reminders';

type Props = {
  item: VaultItemWithDetails;
  categoryName?: string;
  notificationsEnabled?: boolean;
  notificationTime?: string;
  colors: Palette;
  styles: ReturnType<typeof makeStyles>;
  featureStyles: ReturnType<typeof makeInvestmentStyles>;
  onBack: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onCompleteReminder?: () => void;
  onRescheduleReminder?: () => void;
};

export function getBirthdayReminderStatus(input: {
  globalNotificationsEnabled: boolean;
  birthdayNotificationsEnabled?: boolean;
  itemReminderEnabled?: boolean;
  itemBirthdayDayEnabled?: boolean;
  reminderDaysBefore?: number;
  notificationTime?: string;
}): { enabled: boolean; label: string } {
  const globalEnabled =
    input.globalNotificationsEnabled && (input.birthdayNotificationsEnabled ?? true);
  const rawDays = input.reminderDaysBefore ?? 0;
  const dayEnabled =
    input.itemBirthdayDayEnabled === true ||
    (input.itemBirthdayDayEnabled === undefined &&
      input.itemReminderEnabled !== false &&
      rawDays === 0);
  const advanceEnabled = input.itemReminderEnabled !== false && rawDays > 0;
  if (!globalEnabled || (!dayEnabled && !advanceEnabled)) {
    return { enabled: false, label: 'Reminders disabled' };
  }

  const formattedTime = formatLocalTime12(input.notificationTime);
  const timeSuffix = formattedTime ? ` at ${formattedTime}` : '';
  const daysBefore = rawDays > 0 ? rawDays : 1;
  const scheduleLabels = [];
  if (dayEnabled) scheduleLabels.push('On birthday');
  if (advanceEnabled) scheduleLabels.push(`${daysBefore} day${daysBefore > 1 ? 's' : ''} before`);

  return {
    enabled: true,
    label: `Reminders on · ${scheduleLabels.join(' + ')}${timeSuffix}`,
  };
}

function formatBirthdayDisplay(birthDateString?: string | null): string {
  if (!birthDateString || !birthDateString.trim()) return '—';
  const trimmed = birthDateString.trim();
  try {
    const canonical = parseDateInput(trimmed);
    return formatDisplayDate(canonical);
  } catch {
    return trimmed;
  }
}

function calculateBirthdayDetails(birthDateString?: string | null) {
  if (!birthDateString || !birthDateString.trim()) return null;
  try {
    let canonical = birthDateString.trim();
    try {
      canonical = parseDateInput(canonical);
    } catch {
      // If parseDateInput fails, keep raw string
    }
    const today = new Date();
    const parts = canonical.split('-');
    if (parts.length !== 3) return null;
    const birthYear = parseInt(parts[0], 10);
    const birthMonth = parseInt(parts[1], 10) - 1;
    const birthDay = parseInt(parts[2], 10);
    if (isNaN(birthYear) || isNaN(birthMonth) || isNaN(birthDay)) return null;

    let age = today.getFullYear() - birthYear;
    const hasHadBirthdayThisYear =
      today.getMonth() > birthMonth ||
      (today.getMonth() === birthMonth && today.getDate() >= birthDay);
    if (!hasHadBirthdayThisYear) {
      age -= 1;
    }
    return { age: Math.max(0, age) };
  } catch {
    return null;
  }
}

export default function VaultItemDetailScreen({
  item,
  categoryName,
  notificationsEnabled = true,
  notificationTime,
  colors,
  styles,
  featureStyles,
  onBack,
  onEdit,
  onDelete,
  onCompleteReminder,
  onRescheduleReminder,
}: Props) {
  // Passwords are decrypted only on explicit Show and cleared immediately on hide, item change, unmount, backgrounding, or timeout.
  const [showPassword, setShowPassword] = useState(false);
  const [revealedPassword, setRevealedPassword] = useState<string | null>(null);
  const [loadingPassword, setLoadingPassword] = useState(false);
  const revealRequestRef = useRef(0);

  const hidePassword = () => {
    revealRequestRef.current += 1;
    setShowPassword(false);
    setRevealedPassword(null);
    setLoadingPassword(false);
  };

  useEffect(() => {
    hidePassword();
    return () => {
      revealRequestRef.current += 1;
    };
  }, [item.id]);

  useEffect(() => {
    if (!showPassword) return;
    const timer = setTimeout(hidePassword, 30_000);
    const subscription = AppState?.addEventListener?.('change', (state) => {
      if (state !== 'active') {
        hidePassword();
      }
    });
    return () => {
      clearTimeout(timer);
      subscription?.remove();
    };
  }, [showPassword]);

  const togglePasswordVisibility = () => {
    if (showPassword || loadingPassword) {
      hidePassword();
      return;
    }
    const requestId = ++revealRequestRef.current;
    const targetItemId = item.id;
    setLoadingPassword(true);
    void (async () => {
      try {
        const db = await getDatabase();
        const encrypted = await getEncryptedVaultPassword(db, targetItemId);
        if (revealRequestRef.current !== requestId) return;
        if (!encrypted) {
          hidePassword();
          showAppAlert('Password unavailable', 'No password is stored for this item.');
          return;
        }
        const plaintext = await decryptPassword(encrypted);
        if (revealRequestRef.current !== requestId) return;
        setRevealedPassword(plaintext);
        setShowPassword(true);
      } catch {
        if (revealRequestRef.current !== requestId) return;
        hidePassword();
        showAppAlert(
          'Could not decrypt password',
          'The stored password could not be verified or decrypted.',
        );
      } finally {
        if (revealRequestRef.current === requestId) {
          setLoadingPassword(false);
        }
      }
    })();
  };

  // System back button closes details and returns to Vault list
  useLocalBackHandler(true, 2, onBack);

  const handleDelete = () => {
    showAppAlert(
      `Delete ${item.title}?`,
      'This item will be permanently removed from your vault.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: onDelete,
        },
      ],
    );
  };

  const getItemMeta = () => {
    switch (item.type) {
      case 'NOTE':
        return {
          headerTitle: 'Note details',
          icon: 'notebook-outline' as const,
          badgeLabel: 'Secure Note',
        };
      case 'PASSWORD':
        return {
          headerTitle: 'Password details',
          icon: 'key-outline' as const,
          badgeLabel: 'Password',
        };
      case 'BIRTHDAY':
        return {
          headerTitle: 'Birthday details',
          icon: 'cake-variant-outline' as const,
          badgeLabel: 'Birthday',
        };
      case 'REMINDER':
        return {
          headerTitle: 'Reminder details',
          icon: 'bell-outline' as const,
          badgeLabel: 'Reminder',
        };
      default:
        return {
          headerTitle: 'Vault details',
          icon: 'shield-outline' as const,
          badgeLabel: 'Vault Item',
        };
    }
  };

  const meta = getItemMeta();
  const birthdayInfo = item.type === 'BIRTHDAY' ? calculateBirthdayDetails(item.birthDate) : null;

  return (
    <View style={styles.screen}>
      <StickyScreenHeader>
        {/* Header matching Investment Details reference pattern */}
        <View style={[styles.header, { gap: 10 }]}>
          <Pressable
            style={styles.headerIcon}
            accessibilityRole="button"
            accessibilityLabel="Back to Vault"
            onPress={onBack}
          >
            <MaterialCommunityIcons name="arrow-left" size={22} color={colors.text} />
          </Pressable>
          <Text
            numberOfLines={1}
            style={[styles.pageTitle, { fontSize: 20, flex: 1, textAlign: 'center' }]}
          >
            {meta.headerTitle}
          </Text>
          <View style={featureStyles.headerActions}>
            <Pressable
              style={styles.headerIcon}
              accessibilityRole="button"
              accessibilityLabel={`Edit ${item.title}`}
              onPress={onEdit}
            >
              <MaterialCommunityIcons name="pencil-outline" size={21} color={colors.accent} />
            </Pressable>
            <Pressable
              style={styles.headerIcon}
              accessibilityRole="button"
              accessibilityLabel={`Delete ${item.title}`}
              onPress={handleDelete}
            >
              <MaterialCommunityIcons name="delete-outline" size={21} color={colors.danger} />
            </Pressable>
          </View>
        </View>
      </StickyScreenHeader>
      <ScrollView
        contentContainerStyle={[styles.content, { paddingTop: 4 }]}
        showsVerticalScrollIndicator={false}
      >
        <Card styles={styles}>
          {/* Top Summary / Identification Row */}
          <View style={featureStyles.detailBankRow}>
            <View style={featureStyles.bankIcon}>
              <MaterialCommunityIcons name={meta.icon} size={24} color={colors.accent} />
            </View>
            <View style={featureStyles.flex}>
              <Text style={styles.sectionTitle} numberOfLines={2}>
                {item.title}
              </Text>
              <Text style={styles.smallMuted}>{categoryName || 'Uncategorized'}</Text>
            </View>
            <View style={[featureStyles.statusTag, { backgroundColor: colors.accentSoft }]}>
              <Text style={[featureStyles.statusText, { color: colors.accent }]}>
                {meta.badgeLabel}
              </Text>
            </View>
          </View>

          {/* Note Type Content */}
          {item.type === 'NOTE' && (
            <View style={{ marginTop: 18 }}>
              <Text style={[styles.eyebrow, { marginBottom: 8 }]}>NOTE CONTENT</Text>
              <View
                style={{
                  backgroundColor: colors.surfaceAlt,
                  borderColor: colors.border,
                  borderWidth: 1,
                  borderRadius: 14,
                  padding: 14,
                  minHeight: 80,
                }}
              >
                <Text
                  selectable
                  style={{
                    color: colors.text,
                    fontSize: 14,
                    lineHeight: 22,
                  }}
                >
                  {item.content || 'No content provided'}
                </Text>
              </View>
            </View>
          )}

          {/* Password Type Content */}
          {item.type === 'PASSWORD' && (
            <View style={{ marginTop: 14 }}>
              {/* Username / Email Row */}
              <View
                style={[
                  featureStyles.detailValueItem,
                  featureStyles.detailFullWidth,
                  { paddingTop: 12 },
                ]}
              >
                <Text style={featureStyles.depositMetricLabel}>USERNAME / EMAIL</Text>
                <Text
                  selectable
                  style={[
                    featureStyles.depositValue,
                    { fontSize: 16, marginTop: 2 },
                    !item.username && { color: colors.muted, fontStyle: 'italic' },
                  ]}
                >
                  {item.username || 'Not provided'}
                </Text>
              </View>

              {/* Password Row with Show/Hide toggle */}
              <View
                style={[
                  featureStyles.detailValueItem,
                  featureStyles.detailFullWidth,
                  { paddingTop: 12 },
                ]}
              >
                <View style={styles.rowBetween}>
                  <Text style={featureStyles.depositMetricLabel}>PASSWORD</Text>
                  {showPassword ? (
                    <Text style={{ fontSize: 10, fontWeight: '700', color: colors.warning }}>
                      Auto-hides in 30s
                    </Text>
                  ) : null}
                </View>
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    marginTop: 6,
                    paddingHorizontal: 12,
                    paddingVertical: 10,
                    borderRadius: 12,
                    backgroundColor: colors.surfaceAlt,
                    borderWidth: 1,
                    borderColor: colors.border,
                  }}
                >
                  <Text
                    selectable={showPassword}
                    style={[
                      {
                        color: colors.text,
                        fontSize: 15,
                        fontWeight: '700',
                        flex: 1,
                        marginRight: 8,
                        fontFamily: 'monospace',
                      },
                      !showPassword && { letterSpacing: 2.5 },
                    ]}
                  >
                    {showPassword
                      ? (revealedPassword ?? '—')
                      : loadingPassword
                        ? 'Decrypting…'
                        : '••••••••••••'}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={showPassword ? 'Hide password' : 'Show password'}
                    style={{
                      width: 36,
                      height: 36,
                      borderRadius: 10,
                      backgroundColor: colors.accentSoft,
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                    onPress={togglePasswordVisibility}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  >
                    <MaterialCommunityIcons
                      name={showPassword ? 'eye-off-outline' : 'eye-outline'}
                      size={20}
                      color={colors.accent}
                    />
                  </Pressable>
                </View>
              </View>

              {/* Optional Website / App URL */}
              {Boolean(item.url?.trim()) && (
                <View
                  style={[
                    featureStyles.detailValueItem,
                    featureStyles.detailFullWidth,
                    { paddingTop: 12 },
                  ]}
                >
                  <Text style={featureStyles.depositMetricLabel}>WEBSITE / APP URL</Text>
                  <Text
                    selectable
                    style={[
                      featureStyles.depositValue,
                      { fontSize: 15, color: colors.accent, marginTop: 2 },
                    ]}
                  >
                    {item.url}
                  </Text>
                </View>
              )}

              {/* Optional Notes */}
              {Boolean(item.notes?.trim()) && (
                <View style={{ marginTop: 14 }}>
                  <Text style={[styles.eyebrow, { marginBottom: 6 }]}>NOTES</Text>
                  <View
                    style={{
                      backgroundColor: colors.surfaceAlt,
                      borderColor: colors.border,
                      borderWidth: 1,
                      borderRadius: 12,
                      padding: 12,
                    }}
                  >
                    <Text
                      selectable
                      style={{
                        color: colors.text,
                        fontSize: 13,
                        lineHeight: 20,
                      }}
                    >
                      {item.notes}
                    </Text>
                  </View>
                </View>
              )}
            </View>
          )}

          {/* Birthday Type Content */}
          {item.type === 'BIRTHDAY' && (
            <View style={{ marginTop: 14 }}>
              <View style={featureStyles.detailsGrid}>
                <View style={featureStyles.detailValueItem}>
                  <Text style={featureStyles.depositMetricLabel}>DATE OF BIRTH</Text>
                  <Text style={[featureStyles.depositValue, { fontSize: 16, marginTop: 2 }]}>
                    {formatBirthdayDisplay(item.birthDate)}
                  </Text>
                </View>

                <View style={featureStyles.detailValueItem}>
                  <Text style={featureStyles.depositMetricLabel}>CURRENT AGE</Text>
                  <Text style={[featureStyles.depositValue, { fontSize: 16, marginTop: 2 }]}>
                    {birthdayInfo ? `${birthdayInfo.age} years old` : '—'}
                  </Text>
                </View>

                <View style={[featureStyles.detailValueItem, featureStyles.detailFullWidth]}>
                  <Text style={featureStyles.depositMetricLabel}>REMINDER STATUS</Text>
                  {(() => {
                    const reminderStatus = getBirthdayReminderStatus({
                      globalNotificationsEnabled: notificationsEnabled,
                      itemReminderEnabled: item.reminderEnabled,
                      itemBirthdayDayEnabled: item.birthdayDayEnabled,
                      reminderDaysBefore: item.reminderDaysBefore,
                      notificationTime,
                    });
                    return (
                      <View
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 8,
                          marginTop: 4,
                        }}
                      >
                        <MaterialCommunityIcons
                          name={reminderStatus.enabled ? 'bell-check-outline' : 'bell-off-outline'}
                          size={20}
                          color={reminderStatus.enabled ? colors.accent : colors.muted}
                        />
                        <Text
                          style={{
                            color: reminderStatus.enabled ? colors.text : colors.muted,
                            fontSize: 14,
                            fontWeight: '700',
                          }}
                        >
                          {reminderStatus.label}
                        </Text>
                      </View>
                    );
                  })()}
                </View>
              </View>
            </View>
          )}

          {item.type === 'REMINDER' && item.reminderDate && item.reminderTime ? (
            <View style={{ marginTop: 14, gap: 12 }}>
              <View style={featureStyles.detailsGrid}>
                <View style={featureStyles.detailValueItem}>
                  <Text style={featureStyles.depositMetricLabel}>SCHEDULED DATE</Text>
                  <Text style={[featureStyles.depositValue, { fontSize: 16, marginTop: 2 }]}>
                    {formatDisplayDate(item.reminderDate)}
                  </Text>
                </View>
                <View style={featureStyles.detailValueItem}>
                  <Text style={featureStyles.depositMetricLabel}>TIME</Text>
                  <Text style={[featureStyles.depositValue, { fontSize: 16, marginTop: 2 }]}>
                    {formatLocalTime12(`${item.reminderTime}:00`)}
                  </Text>
                </View>
                <View style={featureStyles.detailValueItem}>
                  <Text style={featureStyles.depositMetricLabel}>STATUS</Text>
                  <Text style={[featureStyles.depositValue, { fontSize: 16, marginTop: 2 }]}>
                    {(() => {
                      const status = reminderStatus(
                        item.reminderDate,
                        item.reminderTime,
                        item.completedAt ?? null,
                      );
                      return status.charAt(0).toUpperCase() + status.slice(1);
                    })()}
                  </Text>
                </View>
                <View style={featureStyles.detailValueItem}>
                  <Text style={featureStyles.depositMetricLabel}>ADVANCE</Text>
                  <Text style={[featureStyles.depositValue, { fontSize: 16, marginTop: 2 }]}>
                    {item.advanceNotificationEnabled
                      ? `${item.advanceDays ?? 1} day${(item.advanceDays ?? 1) === 1 ? '' : 's'} before`
                      : 'Off'}
                  </Text>
                </View>
              </View>
              {item.notes ? <Text style={styles.smallMuted}>{item.notes}</Text> : null}
              <View style={{ gap: 8 }}>
                {item.completedAt ? null : (
                  <Button
                    label="Mark completed"
                    onPress={() => onCompleteReminder?.()}
                    styles={styles}
                    colors={colors}
                  />
                )}
                <Button
                  label="Reschedule"
                  secondary
                  onPress={() => onRescheduleReminder?.()}
                  styles={styles}
                  colors={colors}
                />
              </View>
            </View>
          ) : null}

          {/* Metadata Footer Grid */}
          <View style={[featureStyles.detailsGrid, { marginTop: 18 }]}>
            <View style={featureStyles.detailValueItem}>
              <Text style={featureStyles.depositMetricLabel}>CATEGORY</Text>
              <Text style={[styles.smallMuted, { marginTop: 2 }]}>
                {categoryName || 'Uncategorized'}
              </Text>
            </View>

            <View style={featureStyles.detailValueItem}>
              <Text style={featureStyles.depositMetricLabel}>LAST UPDATED</Text>
              <Text style={[styles.smallMuted, { marginTop: 2 }]}>
                {item.updatedAt
                  ? (() => {
                      try {
                        return formatDisplayDate(parseDateInput(item.updatedAt.slice(0, 10)));
                      } catch {
                        return item.updatedAt.slice(0, 10);
                      }
                    })()
                  : '—'}
              </Text>
            </View>
          </View>
        </Card>
      </ScrollView>
    </View>
  );
}
