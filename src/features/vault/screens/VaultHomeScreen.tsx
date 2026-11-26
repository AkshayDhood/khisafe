import { MaterialCommunityIcons } from '@expo/vector-icons';
import { memo, useMemo, useState } from 'react';
import { Alert, Modal, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import Button from '../../../shared/components/Button/Button';
import Card from '../../../shared/components/Card/Card';
import Chip from '../../../shared/components/Chip/Chip';
import EmptyState from '../../../shared/components/EmptyState/EmptyState';
import SectionHeading from '../../../shared/components/SectionHeading/SectionHeading';
import type { VaultCategory, VaultItemType } from '../../../core/vault/types';
import { isDefaultVaultCategory } from '../../../core/vault';
import type { Palette, makeStyles } from '../../../shared/theme/makeStyles';
import { makeInvestmentStyles } from '../../investments/utils/investmentStyles';
import VaultItemDetailScreen from './VaultItemDetailScreen';
import { formatDisplayDate, parseDateInput } from '../../../shared/utils/dates';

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
};

type Props = {
  items: VaultItemWithDetails[];
  categories: VaultCategory[];
  loading?: boolean;
  styles: ReturnType<typeof makeStyles>;
  colors: Palette;
  onOpenFinance: () => void;
  onOpenSettings: () => void;
  onAddItem: (type?: VaultItemType) => void;
  onEditItem: (item: VaultItemWithDetails) => void;
  onDeleteItem: (item: VaultItemWithDetails) => void;
  initialSelectedId?: string | null;
};

export const VaultHomeHeader = memo(function VaultHomeHeader({
  styles,
  colors,
  onToggleSearch,
  onOpenFinance,
  onOpenSettings,
  hasItems,
  onPressAdd,
}: {
  styles: ReturnType<typeof makeStyles>;
  colors: Palette;
  onToggleSearch: () => void;
  onOpenFinance: () => void;
  onOpenSettings: () => void;
  hasItems?: boolean;
  onPressAdd?: () => void;
}) {
  return (
    <View style={styles.header}>
      <View>
        <Text style={styles.eyebrow}>YOUR SECRETS, IN ONE PLACE</Text>
        <Text style={styles.pageTitle}>Vault</Text>
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        {hasItems && onPressAdd ? (
          <Button label="＋ Add" onPress={onPressAdd} styles={styles} colors={colors} small />
        ) : null}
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

export default function VaultHomeScreen({
  items,
  categories,
  loading = false,
  styles,
  colors,
  onOpenFinance,
  onOpenSettings,
  onAddItem,
  onEditItem,
  onDeleteItem,
  initialSelectedId = null,
}: Props) {
  const [selectedItemId, setSelectedItemId] = useState<string | null>(initialSelectedId);
  const [showSearch, setShowSearch] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [typeModal, setTypeModal] = useState(false);
  const [selectedType, setSelectedType] = useState<VaultItemType | 'ALL'>('ALL');
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | 'ALL' | 'UNCATEGORIZED'>(
    'ALL',
  );

  const featureStyles = useMemo(() => makeInvestmentStyles(colors), [colors]);

  const categoryMap = useMemo(() => {
    return new Map(categories.map((c) => [c.id, c.name]));
  }, [categories]);

  const selectedItem = useMemo(
    () => (selectedItemId ? (items.find((i) => i.id === selectedItemId) ?? null) : null),
    [items, selectedItemId],
  );

  const filteredItems = useMemo(() => {
    return items.filter((item) => {
      if (selectedType !== 'ALL' && item.type !== selectedType) {
        return false;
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
  }, [items, selectedType, selectedCategoryId, searchQuery, categoryMap, categories]);

  const getItemIcon = (type: VaultItemType): keyof typeof MaterialCommunityIcons.glyphMap => {
    switch (type) {
      case 'NOTE':
        return 'notebook-outline';
      case 'PASSWORD':
        return 'key-outline';
      case 'BIRTHDAY':
        return 'cake-variant-outline';
      default:
        return 'shield-outline';
    }
  };

  if (selectedItem) {
    const catName = selectedItem.categoryId ? categoryMap.get(selectedItem.categoryId) : undefined;
    return (
      <VaultItemDetailScreen
        item={selectedItem}
        categoryName={catName}
        colors={colors}
        styles={styles}
        featureStyles={featureStyles}
        onBack={() => setSelectedItemId(null)}
        onEdit={() => onEditItem(selectedItem)}
        onDelete={() => {
          onDeleteItem(selectedItem);
          setSelectedItemId(null);
        }}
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

        {showSearch && (
          <View style={{ marginBottom: 12 }}>
            <TextInput
              value={searchQuery}
              onChangeText={setSearchQuery}
              placeholder="Search vault items…"
              placeholderTextColor={colors.muted}
              style={[styles.searchInput, { height: 42 }]}
              autoFocus
            />
          </View>
        )}

        {loading && items.length === 0 ? (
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
            {/* Type filter chips */}
            <View style={{ flexDirection: 'row', gap: 6, marginBottom: 8 }}>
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
            </View>

            {/* Category filter chips */}
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={{ marginBottom: 16 }}
            >
              <View style={{ flexDirection: 'row', gap: 6 }}>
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
              </View>
            </ScrollView>

            <Card styles={styles}>
              <SectionHeading
                title="Vault items"
                actionLabel="Add"
                onAction={() => setTypeModal(true)}
                styles={styles}
              />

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
                  let detail = catName || 'Uncategorized';
                  if (item.type === 'BIRTHDAY' && item.birthDate) {
                    const days = item.reminderDaysBefore ?? 0;
                    const reminderText =
                      item.reminderEnabled === false
                        ? 'Reminders off'
                        : days === 0
                          ? 'On birthday'
                          : `${days} day${days > 1 ? 's' : ''} before`;
                    let dateDisplay = item.birthDate;
                    try {
                      dateDisplay = formatDisplayDate(parseDateInput(item.birthDate));
                    } catch {
                      dateDisplay = item.birthDate;
                    }
                    detail = `${detail} · ${dateDisplay} · ${reminderText}`;
                  } else if (item.type === 'PASSWORD' && item.username) {
                    detail = `${detail} · ${item.username}`;
                  }

                  return (
                    <Pressable
                      key={item.id}
                      style={styles.manageRow}
                      onPress={() => setSelectedItemId(item.id)}
                      accessibilityRole="button"
                      accessibilityLabel={`View details for ${item.title}`}
                    >
                      <View style={{ marginRight: 10 }}>
                        <MaterialCommunityIcons name={iconName} size={22} color={colors.accent} />
                      </View>
                      <View style={styles.transactionDescription}>
                        <Text style={styles.rowTitle}>{item.title}</Text>
                        <Text style={styles.smallMuted}>{detail}</Text>
                      </View>
                      <Pressable
                        onPress={(e) => {
                          e.stopPropagation();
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
                          Alert.alert(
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
