import { Alert, useColorScheme } from 'react-native';
import { getDatabase } from '../core/database/connection/expoClient';
import type { DbClient } from '../core/database/connection/adapter';
import { DARK, LIGHT, makeStyles } from '../shared/theme/makeStyles';
import CustomSmsRulesScreen from '../features/sms-import/screens/CustomSmsRulesScreen';
import { usePaisaSnapshot } from '../features/home/hooks/usePaisaSnapshot';
import { AppProviders } from '../providers/AppProviders';

export default function CustomSmsRulesRoute() {
  const systemScheme = useColorScheme();
  const { snapshot, refresh } = usePaisaSnapshot();

  const themeMode = snapshot?.themeMode ?? 'system';
  const isDark = themeMode === 'dark' || (themeMode === 'system' && systemScheme === 'dark');
  const colors = isDark ? DARK : LIGHT;
  const styles = makeStyles(colors);

  const dbAction = async (action: (db: DbClient) => Promise<void>) => {
    try {
      const db = await getDatabase();
      await action(db);
      await refresh();
      return true;
    } catch (cause) {
      Alert.alert(
        'Could not update custom SMS rules',
        cause instanceof Error ? cause.message : 'Please try again.',
      );
      return false;
    }
  };

  return (
    <AppProviders>
      <CustomSmsRulesScreen
        styles={styles}
        colors={colors}
        dbAction={dbAction}
        openDatabase={getDatabase}
      />
    </AppProviders>
  );
}
