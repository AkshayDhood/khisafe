import { View, Text } from 'react-native';
import { makeStyles } from '../../../shared/theme/makeStyles';

export default function SettingRow({
  label,
  detail,
  children,
  styles,
}: {
  label: string;
  detail: string;
  children: React.ReactNode;
  styles: ReturnType<typeof makeStyles>;
}) {
  return (
    <View style={styles.settingRow}>
      <View style={styles.transactionDescription}>
        <Text style={styles.rowTitle}>{label}</Text>
        <Text style={styles.smallMuted}>{detail}</Text>
      </View>
      {children}
    </View>
  );
}
