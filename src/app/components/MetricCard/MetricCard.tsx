import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Pressable, Text, useColorScheme } from 'react-native';
import { DARK, LIGHT, makeStyles } from '../../../theme/makeStyles';
import MoneyAmount from '../MoneyAmount/MoneyAmount';

export default function MetricCard({
  title,
  amountPaise,
  hideAmounts,
  icon,
  styles,
  onPress,
}: {
  title: string;
  amountPaise: number;
  hideAmounts: boolean;
  icon: string;
  styles: ReturnType<typeof makeStyles>;
  onPress?: () => void;
}) {
  const colors = useColorScheme() === 'dark' ? DARK : LIGHT;
  return (
    <Pressable
      style={styles.metricCard}
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={onPress ? title : undefined}
    >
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
    </Pressable>
  );
}
