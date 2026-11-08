import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Text, View, useColorScheme } from 'react-native';
import { DARK, LIGHT, makeStyles } from '../../../styles/makeStyles';
import MoneyAmount from '../MoneyAmount/MoneyAmount';

export default function MetricCard({
  title,
  amountPaise,
  hideAmounts,
  icon,
  styles,
}: {
  title: string;
  amountPaise: number;
  hideAmounts: boolean;
  icon: string;
  styles: ReturnType<typeof makeStyles>;
}) {
  const colors = useColorScheme() === 'dark' ? DARK : LIGHT;
  return (
    <View style={styles.metricCard}>
      <MaterialCommunityIcons
        style={styles.metricIcon}
        name={icon as never}
        size={19}
        color={colors.accent}
      />
      <Text style={styles.metricTitle}>{title}</Text>
      <MoneyAmount
        amountPaise={amountPaise}
        hideAmounts={hideAmounts}
        compact
        style={styles.metricAmount}
      />
    </View>
  );
}
