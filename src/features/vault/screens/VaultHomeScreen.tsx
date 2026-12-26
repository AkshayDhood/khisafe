import { MaterialCommunityIcons } from '@expo/vector-icons';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Modal, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { showAppAlert } from '../../../shared/components/AppDialog';
import Button from '../../../shared/components/Button/Button';
import Card from '../../../shared/components/Card/Card';
import Chip from '../../../shared/components/Chip/Chip';
import EmptyState from '../../../shared/components/EmptyState/EmptyState';
import SectionHeading from '../../../shared/components/SectionHeading/SectionHeading';
import type { VaultCategory, VaultItemType, VaultRecoveryInfo } from '../../../core/vault/types';
import { isDefaultVaultCategory } from '../../../core/vault';
import type { Palette, makeStyles } from '../../../shared/theme/makeStyles';
import { makeInvestmentStyles } from '../../investments/utils/investmentStyles';
import VaultItemDetailScreen from './VaultItemDetailScreen';
import { formatDisplayDate, parseDateInput } from '../../../shared/utils/dates';
import { reminderDateTime, reminderStatus } from '../services/reminders';

export type VaultItemWithDetails = {
  id: string;
  type: VaultItemType;
  title: string;
  categoryId: string | null;
  categoryName?: string;
  createdAt: string;
  updatedAt: string;
  content?: string;
  username?: string;
  password?: string;
  url?: string;
  notes?: string;
  birthDate?: string;
  reminderDaysBefore?: number;
  reminderEnabled?: boolean;
  birthdayDayEnabled?: boolean;
  reminderDate?: string;
  reminderTime?: string;
  notificationEnabled?: boolean;
  advanceNotificationEnabled?: boolean;
  advanceDays?: number;
  completedAt?: string | null;
  decryptError?: string;
};

type Props = {
  initialSelectedId?: string | null;
  items: VaultItemWithDetails[];
  categories: VaultCategory[];
  loading?: boolean;
  unlocked?: boolean;
  recoveryInfo?: VaultRecoveryInfo | null;
  recoveryBusy?: boolean;
  decryptFailureCount?: number;
  notificationsEnabled?: boolean;
  notificationTime?: string;
  styles: ReturnType<typeof makeStyles>;
  colors: Palette;
  onOpenFinance: () => void;
  onOpenSettings: () => void;
  onAddItem: (type?: VaultItemType) => void;
  onEditItem: (item: VaultItemWithDetails) => void;
  onDeleteItem: (item: VaultItemWithDetails) => void;
  onCompleteReminder?: (item: VaultItemWithDetails) => void;
  onRescheduleReminder?: (item: VaultItemWithDetails) => void;
  onRetryUnlock?: () => void;
  onRestoreFromBackup?: () => void;
  onResetVault?: () => void;
};

export function useReminderStatusClock(items: VaultItemWithDetails[]): Date {
  const [statusNow, setStatusNow] = useState(() => new Date());

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const scheduleNextTransition = () => {
      if (timer) clearTimeout(timer);
      const now = new Date();
      let nextTransitionAt = Number.POSITIVE_INFINITY;
      for (const item of items) {
        if (
          item.type !== 'REMINDER' ||
          item.completedAt ||
          !item.reminderDate ||
          !item.reminderTime
        ) {
          continue;
        }
        try {
          const dueAt = reminderDateTime(item.reminderDate, item.reminderTime).getTime();
          if (dueAt > now.getTime() && dueAt < nextTransitionAt) {
            nextTransitionAt = dueAt;
          }
        } catch {
          continue;
        }
      }
      if (Number.isFinite(nextTransitionAt)) {
        const delay = Math.min(Math.max(1, nextTransitionAt - now.getTime() + 1), 2_147_483_647);
        timer = setTimeout(() => {
          setStatusNow(new Date());
          scheduleNextTransition();
        }, delay);
      }
    };
    const appStateSubscription = AppState?.addEventListener?.('change', (state) => {
      if (state !== 'active') return;
      setStatusNow(new Date());
      scheduleNextTransition();
    });
    setStatusNow(new Date());
    scheduleNextTransition();
    return () => {
      if (timer) clearTimeout(timer);
      appStateSubscription?.remove();
    };
  }, [items]);

  return statusNow;
}

export const VaultHomeHeader = memo(function VaultHomeHeader({
  styles,
  colors,
  onToggleSearch,
  onOpenFinance,
  onOpenSettings,
}: {
  styles: ReturnType<typeof makeStyles>;
  colors: Palette;
  onToggleSearch: () => void;
  onOpenFinance: () => void;
  onOpenSettings: () => void;
}) {
  return (
    <View style={styles.header}>
      <View>
        <Text style={styles.eyebrow}>YOUR SECRETS, IN ONE PLACE</Text>
        <Text style={styles.pageTitle}>Vault</Text>
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Pressable
          style={styles.headerIcon}
          onPress={onToggleSearch}
          accessibilityRole="button"
          accessibilityLabel="Search vault"
          hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
        >
          <MaterialCommunityIcons name="magnify" size={23} color={colors.text} />
        </Pressable>
        <Pressable
          style={styles.headerIcon}
          onPress={onOpenFinance}
          accessibilityRole="button"
          accessibilityLabel="Finance"
          hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
        >
          <MaterialCommunityIcons name="wallet-outline" size={22} color={colors.text} />
        </Pressable>
        <Pressable
          style={styles.headerIcon}
          onPress={onOpenSettings}
          accessibilityRole="button"
          accessibilityLabel="Vault settings"
          hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
        >
          <MaterialCommunityIcons name="cog-outline" size={22} color={colors.text} />
        </Pressable>
      </View>
    </View>
  );
});

function recoveryCopy(info: VaultRecoveryInfo): { title: string; body: string } {
  switch (info.kind) {
    case 'key_invalidated':
      return {
        title: 'Vault key permanently invalidated',
        body: 'Device biometrics or lock-screen credentials changed, invalidating the Vault key. Your encrypted Vault records were preserved and have not been deleted.',
      };
    case 'security_upgrade_required':
      return {
        title: 'Vault key security upgrade required',
        body: 'Device screen lock was enabled after the Vault key was created without authentication. Your encrypted Vault records were preserved and require recovery or reset.',
      };
    case 'key_missing':
    case 'metadata_missing':
      return {
        title: 'Vault encryption key missing',
        body: 'Encrypted Vault data exists on this device, but its encryption key or key metadata is missing. Existing Vault records were preserved.',
      };
    case 'wrapped_key_corrupt':
    case 'metadata_invalid':
    case 'metadata_unsupported':
      return {
        title: 'Vault key could not be verified',
        body: 'Stored Vault key metadata could not be authenticated or uses an unsupported format. Existing Vault records were preserved.',
      };
    default:
      return {
        title: 'Vault recovery required',
        body:
          info.message ||
          'Vault could not be unlocked with the current device key. Existing encrypted records were preserved.',
      };
  }
}

export default function VaultHomeScreen({
  initialSelectedId = null,
  items,
  categories,
  loading = false,
  unlocked = true,
  recoveryInfo = null,
  recoveryBusy = false,
  decryptFailureCount = 0,
  notificationsEnabled = true,
  notificationTime,
  styles,
  colors,
  onOpenFinance,
  onOpenSettings,
  onAddItem,
  onEditItem,
  onDeleteItem,
  onCompleteReminder,
  onRescheduleReminder,
  onRetryUnlock,
  onRestoreFromBackup,
  onResetVault,
}: Props) {
  const recoveryRequired = Boolean(recoveryInfo?.recoveryRequired);
  const authPromptRequired =
    !recoveryRequired &&
    (recoveryInfo?.kind === 'auth_required' || recoveryInfo?.kind === 'locked' || !unlocked);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(initialSelectedId);
  useEffect(() => {
    if (initialSelectedId) setSelectedItemId(initialSelectedId);
  }, [initialSelectedId]);
  const [showSearch, setShowSearch] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [typeModal, setTypeModal] = useState(false);
  const [selectedType, setSelectedType] = useState<VaultItemType | 'ALL'>('ALL');
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | 'ALL' | 'UNCATEGORIZED'>(
    'ALL',
  );
  const [reminderFilter, setReminderFilter] = useState<
    'ALL' | 'UPCOMING' | 'OVERDUE' | 'COMPLETED'
  >('ALL');
  const wasUnlocked = useRef(unlocked);
  useEffect(() => {
    if ((!unlocked && wasUnlocked.current) || recoveryRequired) {
      setSelectedItemId(null);
      setSearchQuery('');
    }
    wasUnlocked.current = unlocked && !recoveryRequired;
  }, [unlocked, recoveryRequired]);
  const statusNow = useReminderStatusClock(items);

  const featureStyles = useMemo(() => makeInvestmentStyles(colors), [colors]);

  const categoryMap = useMemo(() => {
    return new Map(categories.map((c) => [c.id, c.name]));
  }, [categories]);

  const selectedItem = useMemo(
    () => (selectedItemId ? (items.find((i) => i.id === selectedItemId) ?? null) : null),
    [items, selectedItemId],
  );

  const typeCounts = useMemo(() => {
    const counts = { NOTE: 0, PASSWORD: 0, BIRTHDAY: 0, REMINDER: 0 };
    for (const item of items) {
      if (item.type in counts) {
        counts[item.type] += 1;
      }
    }
    return counts;
  }, [items]);

  const recentItems = useMemo(() => {
    if (items.length <= 1) return [];
    return [...items]
      .sort((a, b) => (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt))
      .slice(0, 4);
  }, [items]);

  const filteredItems = useMemo(() => {
    return items.filter((item) => {
      if (selectedType !== 'ALL' && item.type !== selectedType) {
        return false;
      }
      if (
        item.type === 'REMINDER' &&
        reminderFilter !== 'ALL' &&
        item.reminderDate &&
        item.reminderTime
      ) {
        const status = reminderStatus(
          item.reminderDate,
          item.reminderTime,
          item.completedAt ?? null,
          statusNow,
        );
        if (reminderFilter !== status.toUpperCase()) return false;
      }
      if (selectedCategoryId !== 'ALL') {
        const selectedCat = categories.find((c) => c.id === selectedCategoryId);
        const isUncategorizedFilter =
          selectedCategoryId === 'UNCATEGORIZED' ||
          (selectedCat && isDefaultVaultCategory(selectedCat.name));
        if (isUncategorizedFilter) {
          const uncategorizedCat = categories.find((c) => isDefaultVaultCategory(c.name));
          const isItemUncategorized =
            item.categoryId === null ||
            item.categoryId === 'UNCATEGORIZED' ||
            (uncategorizedCat && item.categoryId === uncategorizedCat.id) ||
            item.categoryId === selectedCategoryId;
          if (!isItemUncategorized) return false;
        } else if (item.categoryId !== selectedCategoryId) {
          return false;
        }
      }
      if (searchQuery.trim()) {
        const query = searchQuery.trim().toLowerCase();
        const matchesTitle = item.title.toLowerCase().includes(query);
        const catName =
          (item.categoryId ? categoryMap.get(item.categoryId) : '')?.toLowerCase() ?? '';
        const matchesCat = catName.includes(query);
        if (!matchesTitle && !matchesCat) return false;
      }
      return true;
    });
  }, [
    items,
    selectedType,
    selectedCategoryId,
    reminderFilter,
    searchQuery,
    categoryMap,
    categories,
    statusNow,
  ]);

  const getItemIcon = (type: VaultItemType): keyof typeof MaterialCommunityIcons.glyphMap => {
    switch (type) {
      case 'NOTE':
        return 'notebook-outline';
      case 'PASSWORD':
        return 'key-outline';
      case 'BIRTHDAY':
        return 'cake-variant-outline';
      case 'REMINDER':
        return 'bell-outline';
      default:
        return 'shield-outline';
    }
  };

  const getItemAccent = (type: VaultItemType): { bg: string; color: string; label: string } => {
    switch (type) {
      case 'PASSWORD':
        return { bg: colors.accentSoft, color: colors.accent, label: 'Password' };
      case 'NOTE':
        return { bg: colors.warningSoft, color: colors.warning, label: 'Note' };
      case 'BIRTHDAY':
        return { bg: colors.positiveSoft, color: colors.positive, label: 'Birthday' };
      case 'REMINDER':
        return { bg: colors.dangerSoft, color: colors.danger, label: 'Reminder' };
      default:
        return { bg: colors.accentSoft, color: colors.accent, label: 'Item' };
    }
  };

  if (selectedItem && unlocked && !recoveryRequired && !selectedItem.decryptError) {
    const catName = selectedItem.categoryId ? categoryMap.get(selectedItem.categoryId) : undefined;
    return (
      <VaultItemDetailScreen
        item={selectedItem}
        categoryName={catName}
        notificationsEnabled={notificationsEnabled}
        notificationTime={notificationTime}
        colors={colors}
        styles={styles}
        featureStyles={featureStyles}
        onBack={() => setSelectedItemId(null)}
        onEdit={() => onEditItem(selectedItem)}
        onDelete={() => {
          onDeleteItem(selectedItem);
          setSelectedItemId(null);
        }}
        onCompleteReminder={() => onCompleteReminder?.(selectedItem)}
        onRescheduleReminder={() => onRescheduleReminder?.(selectedItem)}
      />
    );
  }

  return (
    <>
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <VaultHomeHeader
          styles={styles}
          colors={colors}
          onToggleSearch={() => setShowSearch((prev) => !prev)}
          onOpenFinance={onOpenFinance}
          onOpenSettings={onOpenSettings}
        />

        {showSearch && !recoveryRequired && !authPromptRequired && (
          <View style={{ marginBottom: 4, position: 'relative', justifyContent: 'center' }}>
            <TextInput
              value={searchQuery}
              onChangeText={setSearchQuery}
              placeholder="Search vault items…"
              placeholderTextColor={colors.muted}
              style={[styles.searchInput, { paddingRight: searchQuery ? 42 : 14 }]}
              autoFocus
            />
            {searchQuery ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Clear vault search"
                onPress={() => setSearchQuery('')}
                style={{
                  position: 'absolute',
                  right: 6,
                  width: 34,
                  height: 34,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <MaterialCommunityIcons name="close-circle" size={18} color={colors.muted} />
              </Pressable>
            ) : null}
          </View>
        )}

        {loading && items.length === 0 && !recoveryRequired && !authPromptRequired ? (
          <Card styles={styles}>
            <View
              style={{
                backgroundColor: colors.surfaceAlt,
                borderRadius: 6,
                width: '70%',
                height: 16,
              }}
            />
            <View
              style={{
                backgroundColor: colors.surfaceAlt,
                borderRadius: 6,
                width: '45%',
                height: 12,
                marginTop: 10,
              }}
            />
          </Card>
        ) : recoveryRequired && recoveryInfo ? (
          (() => {
            const copy = recoveryCopy(recoveryInfo);
            return (
              <Card styles={styles}>
                <View style={featureStyles.emptyState}>
                  <View style={featureStyles.emptyIcon}>
                    <MaterialCommunityIcons
                      name="shield-alert-outline"
                      size={28}
                      color={colors.danger}
                    />
                  </View>
                  <Text style={featureStyles.emptyTitle}>{copy.title}</Text>
                  <Text style={featureStyles.emptyBody}>{copy.body}</Text>
                  {items.length > 0 ? (
                    <Text style={[styles.smallMuted, { textAlign: 'center', marginBottom: 12 }]}>
                      {items.length} encrypted Vault item{items.length === 1 ? '' : 's'} remain
                      preserved on this device.
                    </Text>
                  ) : null}
                  <View style={{ width: '100%', gap: 10, marginTop: 4 }}>
                    {onRestoreFromBackup ? (
                      <Button
                        label={recoveryBusy ? 'Restoring Vault…' : 'Restore from backup'}
                        disabled={recoveryBusy}
                        onPress={onRestoreFromBackup}
                        styles={styles}
                        colors={colors}
                      />
                    ) : null}
                    {onResetVault ? (
                      <Button
                        label={recoveryBusy ? 'Resetting Vault…' : 'Reset Vault'}
                        secondary
                        disabled={recoveryBusy}
                        onPress={onResetVault}
                        styles={styles}
                        colors={colors}
                      />
                    ) : null}
                  </View>
                </View>
              </Card>
            );
          })()
        ) : authPromptRequired ? (
          <Card styles={styles}>
            <View style={featureStyles.emptyState}>
              <View style={featureStyles.emptyIcon}>
                <MaterialCommunityIcons
                  name="shield-lock-outline"
                  size={27}
                  color={colors.accent}
                />
              </View>
              <Text style={featureStyles.emptyTitle}>Vault authentication required</Text>
              <Text style={featureStyles.emptyBody}>
                {recoveryInfo?.message ||
                  'Unlock your device screen lock or biometrics to decrypt and view Vault items.'}
              </Text>
              {onRetryUnlock ? (
                <Button
                  label={recoveryBusy ? 'Unlocking Vault…' : 'Unlock Vault'}
                  disabled={recoveryBusy}
                  onPress={onRetryUnlock}
                  styles={styles}
                  colors={colors}
                />
              ) : null}
            </View>
          </Card>
        ) : items.length === 0 ? (
          <Card styles={styles}>
            <View style={featureStyles.emptyState}>
              <View style={featureStyles.emptyIcon}>
                <MaterialCommunityIcons
                  name="shield-lock-outline"
                  size={27}
                  color={colors.accent}
                />
              </View>
              <Text style={featureStyles.emptyTitle}>No vault items yet</Text>
              <Text style={featureStyles.emptyBody}>
                Securely store your notes, passwords, and birthday reminders in one place.
              </Text>
              <Button
                label="＋ Add to Vault"
                onPress={() => setTypeModal(true)}
                styles={styles}
                colors={colors}
              />
            </View>
          </Card>
        ) : (
          <>
            {/* Vault Items Summary Banner (uses shared app theme tokens) */}
            <View
              style={{
                backgroundColor: colors.surface,
                borderColor: colors.border,
                borderWidth: 1,
                borderRadius: 20,
                padding: 16,
                gap: 14,
              }}
            >
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, flex: 1 }}>
                  <View
                    style={{
                      width: 42,
                      height: 42,
                      borderRadius: 13,
                      backgroundColor: colors.accentSoft,
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <MaterialCommunityIcons
                      name="shield-lock-outline"
                      size={22}
                      color={colors.accent}
                    />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: colors.text, fontSize: 16, fontWeight: '800' }}>
                      {items.length} Vault {items.length === 1 ? 'Item' : 'Items'}
                    </Text>
                    <Text
                      numberOfLines={1}
                      style={{
                        color: colors.muted,
                        fontSize: 12,
                        fontWeight: '500',
                        marginTop: 2,
                      }}
                    >
                      Your private items are securely stored.
                    </Text>
                  </View>
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Add to Vault"
                  onPress={() => setTypeModal(true)}
                  style={({ pressed }) => [
                    {
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 4,
                      paddingHorizontal: 13,
                      paddingVertical: 8,
                      borderRadius: 12,
                      backgroundColor: colors.accentFill,
                    },
                    pressed && { opacity: 0.85 },
                  ]}
                >
                  <MaterialCommunityIcons name="plus" size={16} color={colors.onAccent} />
                  <Text style={{ color: colors.onAccent, fontSize: 12, fontWeight: '800' }}>
                    Add
                  </Text>
                </Pressable>
              </View>

              {/* Quick type navigation grid */}
              <View style={{ flexDirection: 'row', gap: 8 }}>
                {(
                  [
                    { type: 'PASSWORD' as const, label: 'Logins', icon: 'key-outline' as const },
                    { type: 'NOTE' as const, label: 'Notes', icon: 'notebook-outline' as const },
                    {
                      type: 'BIRTHDAY' as const,
                      label: 'Birthdays',
                      icon: 'cake-variant-outline' as const,
                    },
                    { type: 'REMINDER' as const, label: 'Alerts', icon: 'bell-outline' as const },
                  ] as const
                ).map((entry) => {
                  const isActive = selectedType === entry.type;
                  return (
                    <Pressable
                      key={entry.type}
                      accessibilityRole="button"
                      accessibilityState={{ selected: isActive }}
                      onPress={() =>
                        setSelectedType((prev) => (prev === entry.type ? 'ALL' : entry.type))
                      }
                      style={{
                        flex: 1,
                        paddingVertical: 10,
                        paddingHorizontal: 6,
                        borderRadius: 14,
                        backgroundColor: isActive ? colors.accentSoft : colors.surfaceAlt,
                        borderWidth: 1,
                        borderColor: isActive ? colors.accent : colors.border,
                        alignItems: 'center',
                        gap: 3,
                      }}
                    >
                      <MaterialCommunityIcons
                        name={entry.icon}
                        size={17}
                        color={isActive ? colors.accent : colors.muted}
                      />
                      <Text
                        style={{
                          color: isActive ? colors.accent : colors.text,
                          fontSize: 14,
                          fontWeight: '800',
                        }}
                      >
                        {typeCounts[entry.type]}
                      </Text>
                      <Text
                        numberOfLines={1}
                        style={{
                          color: isActive ? colors.accent : colors.muted,
                          fontSize: 10,
                          fontWeight: '600',
                        }}
                      >
                        {entry.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            {/* Recently Updated Strip (metadata only — never secrets) */}
            {recentItems.length > 0 && selectedType === 'ALL' && !searchQuery.trim() ? (
              <View style={{ gap: 8 }}>
                <Text style={[styles.eyebrow, { paddingHorizontal: 2 }]}>RECENTLY UPDATED</Text>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={{ gap: 10 }}
                >
                  {recentItems.map((item) => {
                    const accentMeta = getItemAccent(item.type);
                    const iconName = getItemIcon(item.type);
                    return (
                      <Pressable
                        key={`recent-${item.id}`}
                        accessibilityRole="button"
                        accessibilityLabel={`Open ${item.title}`}
                        onPress={() => {
                          if (item.decryptError) {
                            showAppAlert(
                              `Unable to decrypt ${item.title}`,
                              'This item could not be decrypted with the active Vault key. Its encrypted record was preserved.',
                            );
                            return;
                          }
                          setSelectedItemId(item.id);
                        }}
                        style={({ pressed }) => [
                          {
                            width: 148,
                            padding: 12,
                            borderRadius: 16,
                            backgroundColor: colors.surface,
                            borderWidth: 1,
                            borderColor: colors.border,
                            gap: 8,
                          },
                          pressed && { opacity: 0.85 },
                        ]}
                      >
                        <View
                          style={{
                            width: 30,
                            height: 30,
                            borderRadius: 9,
                            backgroundColor: accentMeta.bg,
                            alignItems: 'center',
                            justifyContent: 'center',
                          }}
                        >
                          <MaterialCommunityIcons
                            name={iconName}
                            size={16}
                            color={accentMeta.color}
                          />
                        </View>
                        <View>
                          <Text numberOfLines={1} style={styles.rowTitle}>
                            {item.title}
                          </Text>
                          <Text numberOfLines={1} style={styles.smallMuted}>
                            {accentMeta.label}
                          </Text>
                        </View>
                      </Pressable>
                    );
                  })}
                </ScrollView>
              </View>
            ) : null}

            {/* Type filter chips */}
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ flexDirection: 'row', gap: 6, paddingVertical: 2 }}
            >
              <Chip
                label="All"
                selected={selectedType === 'ALL'}
                onPress={() => setSelectedType('ALL')}
                styles={styles}
              />
              <Chip
                label="Notes"
                selected={selectedType === 'NOTE'}
                onPress={() => setSelectedType('NOTE')}
                styles={styles}
              />
              <Chip
                label="Passwords"
                selected={selectedType === 'PASSWORD'}
                onPress={() => setSelectedType('PASSWORD')}
                styles={styles}
              />
              <Chip
                label="Birthdays"
                selected={selectedType === 'BIRTHDAY'}
                onPress={() => setSelectedType('BIRTHDAY')}
                styles={styles}
              />
              <Chip
                label="Reminders"
                selected={selectedType === 'REMINDER'}
                onPress={() => setSelectedType('REMINDER')}
                styles={styles}
              />
            </ScrollView>
            {selectedType === 'REMINDER' ? (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ flexDirection: 'row', gap: 6, paddingVertical: 2 }}
              >
                {(['ALL', 'UPCOMING', 'OVERDUE', 'COMPLETED'] as const).map((filter) => (
                  <Chip
                    key={filter}
                    label={filter[0] + filter.slice(1).toLowerCase()}
                    selected={reminderFilter === filter}
                    onPress={() => setReminderFilter(filter)}
                    styles={styles}
                  />
                ))}
              </ScrollView>
            ) : null}

            {/* Category filter chips */}
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ flexDirection: 'row', gap: 6, paddingVertical: 2 }}
            >
              <Chip
                label="All Categories"
                selected={selectedCategoryId === 'ALL'}
                onPress={() => setSelectedCategoryId('ALL')}
                styles={styles}
              />
              {categories.map((cat) => (
                <Chip
                  key={cat.id}
                  label={cat.name}
                  selected={selectedCategoryId === cat.id}
                  onPress={() => setSelectedCategoryId(cat.id)}
                  styles={styles}
                />
              ))}
            </ScrollView>

            <Card styles={styles}>
              <SectionHeading
                title="Vault items"
                actionLabel="Add"
                onAction={() => setTypeModal(true)}
                styles={styles}
              />

              {decryptFailureCount > 0 ? (
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'flex-start',
                    gap: 10,
                    backgroundColor: colors.dangerSoft,
                    borderRadius: 12,
                    padding: 12,
                    marginBottom: 12,
                  }}
                >
                  <MaterialCommunityIcons
                    name="alert-circle-outline"
                    size={20}
                    color={colors.danger}
                    style={{ marginTop: 1 }}
                  />
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.rowTitle, { color: colors.danger }]}>
                      {decryptFailureCount} item{decryptFailureCount === 1 ? '' : 's'} could not be
                      decrypted
                    </Text>
                    <Text style={styles.smallMuted}>
                      Affected encrypted data was preserved and was not deleted.
                    </Text>
                  </View>
                </View>
              ) : null}

              {filteredItems.length === 0 ? (
                <EmptyState
                  title="No vault items"
                  body={
                    searchQuery
                      ? 'No items match your filter.'
                      : 'Keep your notes, passwords and birthdays securely encrypted.'
                  }
                />
              ) : (
                filteredItems.map((item) => {
                  const catName = item.categoryId ? categoryMap.get(item.categoryId) : undefined;
                  const iconName = getItemIcon(item.type);
                  const accentMeta = getItemAccent(item.type);
                  let detail = item.decryptError
                    ? 'Unable to decrypt stored fields'
                    : catName || 'Uncategorized';
                  if (!item.decryptError && item.type === 'BIRTHDAY' && item.birthDate) {
                    const days = item.reminderDaysBefore ?? 1;
                    const reminderParts = [];
                    if (item.birthdayDayEnabled) reminderParts.push('On birthday');
                    if (item.reminderEnabled !== false) {
                      reminderParts.push(`${days} day${days > 1 ? 's' : ''} before`);
                    }
                    const reminderText =
                      reminderParts.length > 0 ? reminderParts.join(' + ') : 'Reminders off';
                    let dateDisplay = item.birthDate;
                    try {
                      dateDisplay = formatDisplayDate(parseDateInput(item.birthDate));
                    } catch {
                      dateDisplay = item.birthDate;
                    }
                    detail = `${detail} · ${dateDisplay} · ${reminderText}`;
                  } else if (
                    !item.decryptError &&
                    item.type === 'REMINDER' &&
                    item.reminderDate &&
                    item.reminderTime
                  ) {
                    const status = reminderStatus(
                      item.reminderDate,
                      item.reminderTime,
                      item.completedAt ?? null,
                      statusNow,
                    );
                    detail = `${detail} · ${status[0]!.toUpperCase()}${status.slice(1)} · ${formatDisplayDate(item.reminderDate)} ${item.reminderTime}`;
                  } else if (!item.decryptError && item.type === 'PASSWORD' && item.username) {
                    detail = `${detail} · ${item.username}`;
                  }

                  return (
                    <Pressable
                      key={item.id}
                      style={[styles.manageRow, { paddingVertical: 10, gap: 6 }]}
                      onPress={() => {
                        if (item.decryptError) {
                          showAppAlert(
                            `Unable to decrypt ${item.title}`,
                            'This item could not be decrypted with the active Vault key. Its encrypted record was preserved.',
                          );
                          return;
                        }
                        setSelectedItemId(item.id);
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={`View details for ${item.title}`}
                    >
                      <View
                        style={{
                          width: 38,
                          height: 38,
                          borderRadius: 12,
                          backgroundColor: item.decryptError ? colors.dangerSoft : accentMeta.bg,
                          alignItems: 'center',
                          justifyContent: 'center',
                          marginRight: 6,
                        }}
                      >
                        <MaterialCommunityIcons
                          name={item.decryptError ? 'shield-alert-outline' : iconName}
                          size={19}
                          color={item.decryptError ? colors.danger : accentMeta.color}
                        />
                      </View>
                      <View style={styles.transactionDescription}>
                        <Text style={styles.rowTitle}>{item.title}</Text>
                        <Text
                          style={[
                            styles.smallMuted,
                            item.decryptError ? { color: colors.danger } : undefined,
                          ]}
                        >
                          {detail}
                        </Text>
                      </View>
                      <Pressable
                        onPress={(e) => {
                          e.stopPropagation();
                          if (item.decryptError) {
                            showAppAlert(
                              `Unable to decrypt ${item.title}`,
                              'Editing is disabled while stored fields cannot be decrypted cleanly, to avoid overwriting your encrypted record.',
                            );
                            return;
                          }
                          onEditItem(item);
                        }}
                        style={styles.iconButton}
                        accessibilityLabel={`Edit ${item.title}`}
                      >
                        <MaterialCommunityIcons
                          name="pencil-outline"
                          size={19}
                          color={colors.accent}
                        />
                      </Pressable>
                      <Pressable
                        onPress={(e) => {
                          e.stopPropagation();
                          showAppAlert(
                            `Delete ${item.title}?`,
                            'This item will be permanently removed from your vault.',
                            [
                              { text: 'Cancel', style: 'cancel' },
                              {
                                text: 'Delete',
                                style: 'destructive',
                                onPress: () => onDeleteItem(item),
                              },
                            ],
                          );
                        }}
                        style={styles.iconButton}
                        accessibilityLabel={`Delete ${item.title}`}
                      >
                        <MaterialCommunityIcons
                          name="delete-outline"
                          size={19}
                          color={colors.danger}
                        />
                      </Pressable>
                    </Pressable>
                  );
                })
              )}
            </Card>
          </>
        )}
      </ScrollView>

      {/* Centered Add Selection Popup matching Investment module */}
      <Modal
        visible={typeModal}
        transparent
        animationType="fade"
        onRequestClose={() => setTypeModal(false)}
      >
        <Pressable
          style={[
            styles.modalBackdrop,
            {
              justifyContent: 'center',
              alignItems: 'center',
              paddingHorizontal: 20,
            },
          ]}
          onPress={() => setTypeModal(false)}
        >
          <Pressable
            style={[
              styles.formSheet,
              {
                width: '100%',
                maxWidth: 400,
                borderRadius: 24,
                padding: 20,
              },
            ]}
            onPress={(e) => e.stopPropagation()}
          >
            <Text style={[styles.modalTitle, { marginBottom: 16 }]}>Add to Vault</Text>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Secure Note"
              style={featureStyles.depositCard}
              onPress={() => {
                setTypeModal(false);
                onAddItem('NOTE');
              }}
            >
              <View style={featureStyles.depositHeader}>
                <View style={featureStyles.bankIcon}>
                  <MaterialCommunityIcons
                    name="note-text-outline"
                    size={24}
                    color={colors.accent}
                  />
                </View>
                <View style={featureStyles.depositName}>
                  <Text style={styles.rowTitle}>Secure Note</Text>
                  <Text style={styles.smallMuted}>Encrypted text and secrets</Text>
                </View>
              </View>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Password"
              style={featureStyles.depositCard}
              onPress={() => {
                setTypeModal(false);
                onAddItem('PASSWORD');
              }}
            >
              <View style={featureStyles.depositHeader}>
                <View style={featureStyles.bankIcon}>
                  <MaterialCommunityIcons name="key-variant" size={24} color={colors.accent} />
                </View>
                <View style={featureStyles.depositName}>
                  <Text style={styles.rowTitle}>Password</Text>
                  <Text style={styles.smallMuted}>Credentials and logins</Text>
                </View>
              </View>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Birthday"
              style={featureStyles.depositCard}
              onPress={() => {
                setTypeModal(false);
                onAddItem('BIRTHDAY');
              }}
            >
              <View style={featureStyles.depositHeader}>
                <View style={featureStyles.bankIcon}>
                  <MaterialCommunityIcons
                    name="cake-variant-outline"
                    size={24}
                    color={colors.accent}
                  />
                </View>
                <View style={featureStyles.depositName}>
                  <Text style={styles.rowTitle}>Birthday</Text>
                  <Text style={styles.smallMuted}>Birthday reminders and dates</Text>
                </View>
              </View>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Reminder"
              style={featureStyles.depositCard}
              onPress={() => {
                setTypeModal(false);
                onAddItem('REMINDER');
              }}
            >
              <View style={featureStyles.depositHeader}>
                <View style={featureStyles.bankIcon}>
                  <MaterialCommunityIcons name="bell-outline" size={24} color={colors.accent} />
                </View>
                <View style={featureStyles.depositName}>
                  <Text style={styles.rowTitle}>Reminder</Text>
                  <Text style={styles.smallMuted}>Private tasks and one-time alerts</Text>
                </View>
              </View>
            </Pressable>

            <Pressable
              style={[styles.cancelButton, { marginTop: 16 }]}
              onPress={() => setTypeModal(false)}
              accessibilityRole="button"
              accessibilityLabel="Cancel"
            >
              <Text style={styles.cancelText}>Cancel</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>
    </>
  );
}
