import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Alert, Pressable, Switch, Text, View } from 'react-native';
import type { DbClient } from '../../../core/database/connection/adapter';
import type { CustomSmsRule } from '../../../core/database/repositories/smsRules';
import {
  deleteCustomSmsRule,
  toggleCustomSmsRule,
} from '../../../core/database/repositories/smsRules';
import { setCustomSmsRulesEnabled } from '../../../core/database/repositories/settings';
import Card from '../../../shared/components/Card/Card';
import SectionHeading from '../../../shared/components/SectionHeading/SectionHeading';
import Button from '../../../shared/components/Button/Button';
import SettingRow from '../../../app/components/SettingRow/SettingRow';
import type { Category } from '../../../shared/types/domain';
import { iconForCategory } from '../../../shared/presentation';
import type { Palette, makeStyles } from '../../../shared/theme/makeStyles';

type Styles = ReturnType<typeof makeStyles>;

type Props = {
  styles: Styles;
  colors: Palette;
  dbAction: (action: (db: DbClient) => Promise<void>) => Promise<boolean>;
  rulesEnabled: boolean;
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
  onRefresh: () => Promise<void>;
};

export function CustomSmsRulesCard({
  styles,
  colors,
  dbAction,
  rulesEnabled,
  busy,
  onBusyChange,
  onRefresh,
}: Props) {
  return (
    <Card styles={styles}>
      <SectionHeading title="Custom SMS Rules" styles={styles} />
      <Text style={styles.bodyText}>
        Automatically categorize transactions based on keywords or phrases detected in incoming bank
        SMS messages.
      </Text>
      <SettingRow
        label="Enable Custom SMS Rules"
        detail="Rules only suggest categories for review."
        styles={styles}
      >
        <Switch
          accessibilityLabel="Enable Custom SMS Rules"
          value={rulesEnabled}
          disabled={busy}
          onValueChange={(enabled) => {
            onBusyChange(true);
            void dbAction((db) => setCustomSmsRulesEnabled(db, enabled))
              .then((success) => (success ? onRefresh() : undefined))
              .finally(() => onBusyChange(false));
          }}
          trackColor={{ false: colors.border, true: colors.accent }}
        />
      </SettingRow>
    </Card>
  );
}

type RuleListProps = {
  styles: Styles;
  colors: Palette;
  rules: CustomSmsRule[];
  categories: Category[];
  rulesEnabled: boolean;
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
  dbAction: (action: (db: DbClient) => Promise<void>) => Promise<boolean>;
  onEditRule: (rule: CustomSmsRule) => void;
  onAddRule: () => void;
  onRefresh: () => Promise<void>;
};

export function CustomSmsRulesListCard({
  styles,
  colors,
  rules,
  categories,
  rulesEnabled,
  busy,
  onBusyChange,
  dbAction,
  onEditRule,
  onAddRule,
  onRefresh,
}: RuleListProps) {
  return (
    <>
      <Card styles={styles}>
        <SectionHeading title="Rules" styles={styles} />
        <Button
          label="Add Rule"
          onPress={onAddRule}
          disabled={!rulesEnabled || busy}
          styles={styles}
          colors={colors}
        />
        {rules.length === 0 ? (
          <View style={styles.emptyState}>
            <Text style={styles.emptyTitle}>No custom SMS rules</Text>
            <Text style={styles.emptyBody}>
              {rulesEnabled ? 'Add a rule to categorize incoming SMS.' : 'Enable rules to add one.'}
            </Text>
          </View>
        ) : null}
      </Card>
      {rules.map((rule) => {
        const category = categories.find((item) => item.id === rule.categoryId);
        return (
          <View
            key={rule.id}
            style={[styles.card, { paddingVertical: 12, flexDirection: 'row', gap: 10 }]}
          >
            <View
              style={[
                styles.transactionDescription,
                { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
              ]}
            >
              <View
                style={[styles.categoryDot, { backgroundColor: category?.color ?? colors.muted }]}
              >
                <MaterialCommunityIcons
                  name={iconForCategory(category?.icon)}
                  size={18}
                  color={colors.onAccent}
                />
              </View>
              <Pressable style={styles.transactionDescription} onPress={() => onEditRule(rule)}>
                <Text style={styles.rowTitle}>{rule.name}</Text>
                <Text style={styles.smallMuted}>Keyword: {rule.keyword}</Text>
                <Text style={styles.smallMuted}>
                  Category: {category?.name ?? 'Category unavailable'}
                  {category?.isArchived ? ' (archived)' : ''}
                </Text>
              </Pressable>
            </View>
            <View style={{ width: 72, alignItems: 'center', justifyContent: 'center' }}>
              <Switch
                accessibilityLabel={`Enable ${rule.name}`}
                value={rule.isEnabled}
                disabled={!rulesEnabled || busy}
                trackColor={{ false: colors.border, true: colors.accent }}
                onValueChange={(enabled) => {
                  if (!rulesEnabled || busy) return;
                  onBusyChange(true);
                  void dbAction((db) => toggleCustomSmsRule(db, rule.id, enabled))
                    .then((success) => (success ? onRefresh() : undefined))
                    .finally(() => onBusyChange(false));
                }}
              />
              <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                <Pressable
                  onPress={() => onEditRule(rule)}
                  style={styles.iconButton}
                  accessibilityRole="button"
                  accessibilityLabel={`Edit ${rule.name}`}
                >
                  <MaterialCommunityIcons name="pencil-outline" size={19} color={colors.accent} />
                </Pressable>
                <Pressable
                  onPress={() =>
                    Alert.alert('Delete rule?', `Remove "${rule.name}" rule`, [
                      { text: 'Cancel', style: 'cancel' },
                      {
                        text: 'Delete',
                        style: 'destructive',
                        onPress: () =>
                          void dbAction((db) => deleteCustomSmsRule(db, rule.id)).then((success) =>
                            success ? onRefresh() : undefined,
                          ),
                      },
                    ])
                  }
                  style={styles.iconButton}
                  accessibilityRole="button"
                  accessibilityLabel={`Delete ${rule.name}`}
                >
                  <MaterialCommunityIcons
                    name="trash-can-outline"
                    size={19}
                    color={colors.danger}
                  />
                </Pressable>
              </View>
            </View>
          </View>
        );
      })}
    </>
  );
}
