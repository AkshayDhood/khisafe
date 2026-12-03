import { ActivityIndicator, Alert, ScrollView } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useState, useCallback } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';
import type { DbClient } from '../../../core/database/connection/adapter';
import type { CustomSmsRule } from '../../../core/database/repositories/smsRules';
import {
  listCategories,
  listCustomSmsRules,
  getCustomSmsRulesEnabled,
} from '../../../core/database/repositories';
import { CustomSmsRulesCard, CustomSmsRulesListCard } from './CustomSmsRulesCard';
import type { Palette, makeStyles } from '../../../shared/theme/makeStyles';
import type { Category } from '../../../shared/types/domain';
import Button from '../../../shared/components/Button/Button';
import SmsPageHeader from './SmsPageHeader';
import { DARK } from '../../../shared/theme/makeStyles';

type Props = {
  styles: ReturnType<typeof makeStyles>;
  colors: Palette;
  dbAction: (action: (db: DbClient) => Promise<void>) => Promise<boolean>;
  openDatabase: () => Promise<DbClient>;
};

export default function CustomSmsRulesScreen({ styles, colors, dbAction, openDatabase }: Props) {
  const router = useRouter();
  const [rules, setRules] = useState<CustomSmsRule[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [rulesEnabled, setRulesEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [busy, setBusy] = useState(false);

  const loadRules = useCallback(async () => {
    const db = await openDatabase();
    const [allRules, allCategories, enabled] = await Promise.all([
      listCustomSmsRules(db),
      listCategories(db),
      getCustomSmsRulesEnabled(db),
    ]);
    return { allRules, allCategories, enabled };
  }, [openDatabase]);

  const refreshRules = useCallback(async () => {
    try {
      const { allRules, allCategories, enabled } = await loadRules();
      setRules(allRules);
      setCategories(allCategories);
      setRulesEnabled(enabled);
      setLoadError(false);
    } catch (error) {
      setLoadError(true);
      Alert.alert(
        'Could not load custom SMS rules',
        error instanceof Error ? error.message : 'Please try again.',
      );
    } finally {
      setLoading(false);
    }
  }, [loadRules]);

  useFocusEffect(
    useCallback(() => {
      let active = true;
      setLoading(true);
      void loadRules()
        .then(({ allRules, allCategories, enabled }) => {
          if (!active) return;
          setRules(allRules);
          setCategories(allCategories);
          setRulesEnabled(enabled);
          setLoadError(false);
        })
        .catch((error: unknown) => {
          if (active) {
            setLoadError(true);
            Alert.alert(
              'Could not load custom SMS rules',
              error instanceof Error ? error.message : 'Please try again.',
            );
          }
        })
        .finally(() => {
          if (active) setLoading(false);
        });

      return () => {
        active = false;
      };
    }, [loadRules]),
  );

  const handleAddRule = () => {
    if (rulesEnabled && !busy) router.push('/custom-sms-rule');
  };

  const handleEditRule = (rule: CustomSmsRule) => {
    router.push({
      pathname: '/custom-sms-rule',
      params: { ruleId: rule.id },
    });
  };

  return (
    <SafeAreaView style={styles.appRoot} edges={['top', 'right', 'bottom', 'left']}>
      <StatusBar style={colors === DARK ? 'light' : 'dark'} />
      <SmsPageHeader title="Custom SMS Rules" styles={styles} colors={colors} />
      <ScrollView contentContainerStyle={styles.content}>
        {loading ? (
          <ActivityIndicator color={colors.accent} />
        ) : loadError ? (
          <Button
            label="Try Again"
            onPress={() => void refreshRules()}
            styles={styles}
            colors={colors}
          />
        ) : (
          <>
            <CustomSmsRulesCard
              styles={styles}
              colors={colors}
              dbAction={dbAction}
              rulesEnabled={rulesEnabled}
              busy={busy}
              onBusyChange={setBusy}
              onRefresh={refreshRules}
            />
            <CustomSmsRulesListCard
              styles={styles}
              colors={colors}
              rules={rules}
              categories={categories}
              rulesEnabled={rulesEnabled}
              busy={busy}
              onBusyChange={setBusy}
              dbAction={dbAction}
              onEditRule={handleEditRule}
              onAddRule={handleAddRule}
              onRefresh={refreshRules}
            />
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}
