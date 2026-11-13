import { Alert, useColorScheme } from 'react-native';
import { getDatabase } from '../core/database/connection/expoClient';
import { isSqliteBusyError } from '../core/database/connection/sqliteBusy';
import { DARK, LIGHT, makeStyles } from '../shared/theme/makeStyles';
import { ValidationError } from '../shared/utils/validation';
import CustomSmsRuleEditScreen from '../features/sms-import/screens/CustomSmsRuleEditScreen';
import { usePaisaSnapshot } from '../features/home/hooks/usePaisaSnapshot';
import type { DbClient } from '../core/database/connection/adapter';
import { AppProviders } from '../providers/AppProviders';

export default function CustomSmsRuleEditRoute() {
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
      if (cause instanceof ValidationError) {
        Alert.alert('Please check the details', cause.message);
      } else if (isSqliteBusyError(cause)) {
        Alert.alert('Could not update safely', 'The local database is busy. Please try again.');
      } else {
        Alert.alert(
          'Could not update safely',
          'The transaction could not be completed. No partial update was saved.',
        );
      }
      return false;
    }
  };

  return (
    <AppProviders>
      <CustomSmsRuleEditScreen
        styles={styles}
        colors={colors}
        dbAction={dbAction}
        openDatabase={getDatabase}
      />
    </AppProviders>
  );
}
