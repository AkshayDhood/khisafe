import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useEffect, useState } from 'react';
import {
  Pressable,
  Text,
  View,
  useColorScheme,
  type StyleProp,
  type TextStyle,
} from 'react-native';
import { DARK, LIGHT, makeStyles } from '../../../theme/makeStyles';
import { formatPaise, formatPaiseCompact } from '../../../shared/utils/format';

export default function MoneyAmount({
  amountPaise,
  hideAmounts,
  compact = false,
  style,
  prefix = '',
}: {
  amountPaise: number;
  hideAmounts: boolean;
  compact?: boolean;
  style?: StyleProp<TextStyle>;
  prefix?: string;
}) {
  const styles = makeStyles(useColorScheme() === 'dark' ? DARK : LIGHT);
  const [revealed, setRevealed] = useState(false);
  useEffect(() => {
    if (!revealed) return;
    const timer = setTimeout(() => setRevealed(false), 5000);
    return () => clearTimeout(timer);
  }, [revealed]);
  const colors = useColorScheme() === 'dark' ? DARK : LIGHT;
  const hidden = hideAmounts && !revealed;
  const value = compact
    ? formatPaiseCompact(amountPaise, hidden)
    : formatPaise(amountPaise, hidden);
  return (
    <View style={styles.moneyAmountRow}>
      <Text numberOfLines={1} style={style}>
        {prefix}
        {value}
      </Text>
      {hideAmounts && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={revealed ? 'Hide amount' : 'Reveal this amount for five seconds'}
          style={styles.revealAmountButton}
          onPress={(event) => {
            event.stopPropagation();
            setRevealed((current) => !current);
          }}
        >
          <MaterialCommunityIcons
            name={revealed ? 'eye-off-outline' : 'eye-outline'}
            size={15}
            color={colors.muted}
          />
        </Pressable>
      )}
    </View>
  );
}
