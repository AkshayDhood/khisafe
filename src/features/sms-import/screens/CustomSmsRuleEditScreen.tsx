import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useCallback, useState } from 'react';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ActivityIndicator,
  Alert,
  Animated,
  Modal,
  Pressable,
  ScrollView,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import type { DbClient } from '../../../core/database/connection/adapter';
import type { CustomSmsRule, SmsMatchType } from '../../../core/database/repositories/smsRules';
import {
  getCustomSmsRule,
  createCustomSmsRule,
  updateCustomSmsRule,
  SMS_RULE_KEYWORD_MAX_LENGTH,
} from '../../../core/database/repositories/smsRules';
import { getCustomSmsRulesEnabled } from '../../../core/database/repositories/settings';
import { getCategory, listCategories } from '../../../core/database/repositories/categories';
import type { Category } from '../../../shared/types/domain';
import Card from '../../../shared/components/Card/Card';
import SectionHeading from '../../../shared/components/SectionHeading/SectionHeading';
import Button from '../../../shared/components/Button/Button';
import ChoiceRow from '../../../app/components/ChoiceRow/ChoiceRow';
import SettingRow from '../../../app/components/SettingRow/SettingRow';
import { iconForCategory } from '../../../shared/presentation';
import type { Palette, makeStyles } from '../../../shared/theme/makeStyles';
import { DARK } from '../../../shared/theme/makeStyles';
import { ValidationError } from '../../../shared/utils/validation';
import SmsPageHeader from './SmsPageHeader';
import { useSheetSwipe } from '../../../shared/theme/useSheetSwipe';

type Props = {
  styles: ReturnType<typeof makeStyles>;
  colors: Palette;
  dbAction: (action: (db: DbClient) => Promise<void>) => Promise<boolean>;
  openDatabase: () => Promise<DbClient>;
};

const MATCH_TYPES: { label: string; value: SmsMatchType }[] = [
  { label: 'Contains', value: 'contains' },
  { label: 'Exact Match', value: 'exact' },
  { label: 'Starts With', value: 'starts_with' },
  { label: 'Ends With', value: 'ends_with' },
];

export default function CustomSmsRuleEditScreen({ styles, colors, dbAction, openDatabase }: Props) {
  const router = useRouter();
  const params = useLocalSearchParams();
  const ruleId = typeof params.ruleId === 'string' ? params.ruleId : null;
  const [name, setName] = useState('');
  const [keyword, setKeyword] = useState('');
  const [matchType, setMatchType] = useState<SmsMatchType>('contains');
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [priority, setPriority] = useState('100');
  const [isEnabled, setIsEnabled] = useState(true);
  const [categories, setCategories] = useState<Category[]>([]);
  const [rule, setRule] = useState<CustomSmsRule | null>(null);
  const [rulesEnabled, setRulesEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [categoryPickerOpen, setCategoryPickerOpen] = useState(false);

  useFocusEffect(
    useCallback(() => {
      let active = true;
      const loadData = async () => {
        try {
          const db = await openDatabase();
          const [allCategories, enabled, existingRule] = await Promise.all([
            listCategories(db),
            getCustomSmsRulesEnabled(db),
            ruleId ? getCustomSmsRule(db, ruleId) : Promise.resolve(null),
          ]);
          if (!active) return;
          if (ruleId && !existingRule) throw new ValidationError('SMS rule no longer exists');
          setCategories(allCategories);
          setLoadError(false);
          setRulesEnabled(enabled);
          if (existingRule) {
            setRule(existingRule);
            setName(existingRule.name);
            setKeyword(existingRule.keyword);
            setMatchType(existingRule.matchType);
            setCategoryId(existingRule.categoryId);
            setPriority(existingRule.priority.toString());
            setIsEnabled(existingRule.isEnabled);
          }
          setLoading(false);
        } catch (error) {
          if (active) {
            setLoadError(true);
            setLoading(false);
            Alert.alert(
              'Could not load SMS rule',
              error instanceof Error ? error.message : 'Please try again.',
            );
          }
        }
      };
      void loadData();
      return () => {
        active = false;
      };
    }, [ruleId, openDatabase]),
  );

  const selectedCategory = categories.find((category) => category.id === categoryId);
  const handleSave = async () => {
    if (saving || loading) return;
    if (!name.trim() || !keyword.trim()) {
      Alert.alert('Check your details', 'Rule name and keyword are required.');
      return;
    }
    if (keyword.length > SMS_RULE_KEYWORD_MAX_LENGTH) {
      Alert.alert(
        'Check your details',
        `Keyword must be ${SMS_RULE_KEYWORD_MAX_LENGTH} characters or fewer.`,
      );
      return;
    }
    if (!selectedCategory || selectedCategory.isArchived) {
      Alert.alert('Check your details', 'Select an available category.');
      return;
    }
    if (!/^-?\d+$/.test(priority.trim()) || !Number.isSafeInteger(Number(priority))) {
      Alert.alert('Check your details', 'Priority must be a whole number.');
      return;
    }
    setSaving(true);
    try {
      const saved = await dbAction(async (db) => {
        const category = await getCategory(db, selectedCategory.id);
        if (!category || category.isArchived) {
          throw new ValidationError('The selected category is no longer available');
        }
        const input = {
          name: name.trim(),
          keyword: keyword.trim(),
          matchType,
          categoryId: selectedCategory.id,
          transactionType: 'any' as const,
          priority: Number(priority),
          isEnabled,
        };
        if (ruleId) {
          if (!rule) throw new ValidationError('SMS rule no longer exists');
          await updateCustomSmsRule(db, ruleId, input);
        } else {
          if (!(await getCustomSmsRulesEnabled(db))) {
            throw new ValidationError('Enable Custom SMS Rules before adding a rule');
          }
          await createCustomSmsRule(db, input);
        }
      });
      if (saved) router.back();
    } finally {
      setSaving(false);
    }
  };

  return (
    <SafeAreaView style={styles.appRoot} edges={['top', 'right', 'bottom', 'left']}>
      <StatusBar style={colors === DARK ? 'light' : 'dark'} />
      <SmsPageHeader title={ruleId ? 'Edit Rule' : 'Create Rule'} styles={styles} colors={colors} />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {loading ? (
          <ActivityIndicator color={colors.accent} />
        ) : loadError ? (
          <Text style={styles.errorText}>Could not load this rule. Go back and try again.</Text>
        ) : (
          <>
            <Card styles={styles}>
              <SectionHeading title="Rule Details" styles={styles} />
              <Text style={styles.formLabel}>Rule Name *</Text>
              <TextInput
                style={styles.textInput}
                placeholder="e.g., Food Delivery"
                placeholderTextColor={colors.muted}
                value={name}
                onChangeText={setName}
                editable={!saving}
                accessibilityLabel="Rule Name"
              />
              <Text style={styles.formLabel}>Keyword or Phrase *</Text>
              <TextInput
                style={styles.textInput}
                placeholder="e.g., Zomato"
                placeholderTextColor={colors.muted}
                value={keyword}
                onChangeText={setKeyword}
                maxLength={SMS_RULE_KEYWORD_MAX_LENGTH}
                editable={!saving}
                accessibilityLabel="Keyword or Phrase"
              />
              <Text style={styles.formLabel}>Match Type</Text>
              <ChoiceRow
                choices={MATCH_TYPES}
                selected={matchType}
                onSelect={(value) => setMatchType(value as SmsMatchType)}
                styles={styles}
              />
              <Text style={styles.formLabel}>Category *</Text>
              <Pressable
                style={[styles.textInput, styles.rowBetween]}
                onPress={() => setCategoryPickerOpen(true)}
                disabled={saving}
                accessibilityRole="button"
                accessibilityLabel="Select Category"
              >
                <Text style={selectedCategory ? styles.rowTitle : styles.smallMuted}>
                  {selectedCategory
                    ? `${selectedCategory.name}${selectedCategory.isArchived ? ' (archived)' : ''}`
                    : 'Select a category'}
                </Text>
                <MaterialCommunityIcons name="chevron-down" size={22} color={colors.muted} />
              </Pressable>
              <Text style={styles.formLabel}>Priority (higher runs first)</Text>
              <TextInput
                style={styles.textInput}
                placeholder="100"
                placeholderTextColor={colors.muted}
                value={priority}
                onChangeText={setPriority}
                keyboardType="numeric"
                editable={!saving}
                accessibilityLabel="Priority"
              />
              <SettingRow
                label="Enable Rule"
                detail={
                  rulesEnabled
                    ? 'Use this rule for incoming SMS.'
                    : 'Enable Custom SMS Rules to change this.'
                }
                styles={styles}
              >
                <Switch
                  accessibilityLabel="Enable Rule"
                  value={isEnabled}
                  onValueChange={setIsEnabled}
                  disabled={saving || !rulesEnabled}
                  trackColor={{ false: colors.border, true: colors.accent }}
                />
              </SettingRow>
            </Card>
            <Button
              label={saving ? 'Saving…' : ruleId ? 'Update Rule' : 'Create Rule'}
              onPress={() => void handleSave()}
              disabled={saving || (!ruleId && !rulesEnabled)}
              styles={styles}
              colors={colors}
            />
            <Pressable style={styles.cancelButton} onPress={() => router.back()}>
              <Text style={styles.cancelText}>Cancel</Text>
            </Pressable>
          </>
        )}
        <CustomSmsCategoryPicker
          visible={categoryPickerOpen}
          categories={categories}
          categoryId={categoryId}
          styles={styles}
          colors={colors}
          onClose={() => setCategoryPickerOpen(false)}
          onSelect={(id) => {
            setCategoryId(id);
            setCategoryPickerOpen(false);
          }}
        />
      </ScrollView>
    </SafeAreaView>
  );
}

export function CustomSmsCategoryPicker({
  visible,
  categories,
  categoryId,
  styles,
  colors,
  onClose,
  onSelect,
}: {
  visible: boolean;
  categories: Category[];
  categoryId: string | null;
  styles: ReturnType<typeof makeStyles>;
  colors: Palette;
  onClose: () => void;
  onSelect: (id: string) => void;
}) {
  const insets = useSafeAreaInsets();
  const swipe = useSheetSwipe(onClose, visible);
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.modalBackdrop}>
        <Animated.View
          style={[styles.formSheet, swipe.sheetStyle, { paddingBottom: insets.bottom }]}
        >
          <View {...swipe.panHandlers}>
            <View style={styles.modalHandle} />
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Select Category</Text>
              <Pressable
                style={styles.iconButton}
                onPress={onClose}
                accessibilityRole="button"
                accessibilityLabel="Close"
              >
                <MaterialCommunityIcons name="close" size={23} color={colors.muted} />
              </Pressable>
            </View>
          </View>
          <ScrollView contentContainerStyle={styles.formContent}>
            {categories.map((category) => (
              <Pressable
                key={category.id}
                style={[styles.manageRow, category.isArchived && { opacity: 0.5 }]}
                disabled={category.isArchived}
                accessibilityRole="button"
                accessibilityLabel={`${category.name}, ${category.kind}${category.isArchived ? ', archived' : ''}`}
                accessibilityState={{
                  selected: category.id === categoryId,
                  disabled: category.isArchived,
                }}
                onPress={() => onSelect(category.id)}
              >
                <View style={[styles.categoryDot, { backgroundColor: category.color }]}>
                  <MaterialCommunityIcons
                    name={iconForCategory(category.icon)}
                    size={18}
                    color={colors.onAccent}
                  />
                </View>
                <View style={styles.transactionDescription}>
                  <Text style={styles.rowTitle}>{category.name}</Text>
                  <Text style={styles.smallMuted}>
                    {category.kind === 'income' ? 'Income' : 'Expense'}
                    {category.isArchived ? ' · Archived' : ''}
                  </Text>
                </View>
                {category.id === categoryId ? (
                  <MaterialCommunityIcons name="check" size={20} color={colors.accent} />
                ) : null}
              </Pressable>
            ))}
            {categories.length === 0 ? (
              <Text style={styles.smallMuted}>No categories available.</Text>
            ) : null}
          </ScrollView>
        </Animated.View>
      </View>
    </Modal>
  );
}
