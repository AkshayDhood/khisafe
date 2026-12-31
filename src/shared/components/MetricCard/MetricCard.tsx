import { memo } from 'react';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Pressable, Text, View } from 'react-native';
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
      <View
        style={{
          width: 32,
          height: 32,
          borderRadius: 10,
          backgroundColor: colors.accentSoft,
          alignItems: 'center',
          justifyContent: 'center',
          marginBottom: 8,
        }}
      >
        <MaterialCommunityIcons name={icon as never} size={17} color={colors.accent} />
      </View>
      <View>
        <Text style={styles.metricTitle} numberOfLines={1}>
          {title}
        </Text>
        <MoneyAmount
          amountPaise={amountPaise}
          hideAmounts={hideAmounts}
          compact
          align="start"
          style={styles.metricAmount}
        />
      </View>
    </Pressable>
  );
}

export default memo(MetricCard);
