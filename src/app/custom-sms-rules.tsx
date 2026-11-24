import { Alert } from 'react-native';
import { getDatabase } from '../core/database/connection/expoClient';
import type { DbClient } from '../core/database/connection/adapter';
import { makeStyles } from '../shared/theme/makeStyles';
import { useTheme } from '../shared/theme/ThemeProvider';
import CustomSmsRulesScreen from '../features/sms-import/screens/CustomSmsRulesScreen';
import { AppProviders, useSharedKhisafeSnapshot } from '../providers/AppProviders';

export default function CustomSmsRulesRoute() {
  const { colors } = useTheme();
  const { refresh } = useSharedKhisafeSnapshot();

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
