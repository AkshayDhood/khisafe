import { MaterialCommunityIcons } from '@expo/vector-icons';
import { memo, useEffect, useState } from 'react';
import { Pressable, Text, View, type StyleProp, type TextStyle } from 'react-native';
import { makeStyles } from '../../theme/makeStyles';
import { useTheme } from '../../theme/ThemeProvider';
import { formatPaise, formatPaiseCompact } from '../../utils/format';

function MoneyAmount({
  amountPaise,
  hideAmounts,
  compact = false,
  align = 'end',
  style,
  prefix = '',
}: {
  amountPaise: number;
  hideAmounts: boolean;
  compact?: boolean;
  align?: 'start' | 'end';
  style?: StyleProp<TextStyle>;
  prefix?: string;
}) {
  const { colors } = useTheme();
  const styles = makeStyles(colors);
  const [revealed, setRevealed] = useState(false);
  useEffect(() => {
    if (!revealed) return;
    const timer = setTimeout(() => setRevealed(false), 5000);
    return () => clearTimeout(timer);
  }, [revealed]);
  const hidden = hideAmounts && !revealed;
  const value = compact
    ? formatPaiseCompact(amountPaise, hidden)
    : formatPaise(amountPaise, hidden);
  return (
    <View style={[styles.moneyAmountRow, align === 'start' && styles.moneyAmountRowStart]}>
      <Text numberOfLines={1} style={style}>
        {prefix}
        {value}
      </Text>
      {hideAmounts && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={revealed ? 'Hide amount' : 'Reveal this amount for five seconds'}
          style={styles.revealAmountButton}
          hitSlop={6}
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

export default memo(MoneyAmount);
