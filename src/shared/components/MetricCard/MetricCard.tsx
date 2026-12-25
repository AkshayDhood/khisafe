import { memo } from 'react';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Pressable, Text } from 'react-native';
import { makeStyles } from '../../theme/makeStyles';
import { useTheme } from '../../theme/ThemeProvider';
import MoneyAmount from '../MoneyAmount/MoneyAmount';

function MetricCard({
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
  const { colors } = useTheme();
  return (
    <Pressable
      style={({ pressed }) => [
        styles.metricCard,
        pressed && Boolean(onPress) && { opacity: 0.86, transform: [{ scale: 0.99 }] },
      ]}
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
        align="start"
        style={styles.metricAmount}
      />
    </Pressable>
  );
}

export default memo(MetricCard);
