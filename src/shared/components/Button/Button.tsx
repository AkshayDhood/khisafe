import { ActivityIndicator, Pressable, Text } from 'react-native';
import type { Palette } from '../../theme/makeStyles';
import { makeStyles } from '../../theme/makeStyles';

export default function Button({
  label,
  onPress,
  secondary = false,
  small = false,
  compact = false,
  disabled = false,
  loading = false,
  styles,
  colors,
}: {
  label: string;
  onPress: () => void;
  secondary?: boolean;
  small?: boolean;
  compact?: boolean;
  disabled?: boolean;
  loading?: boolean;
  styles: ReturnType<typeof makeStyles>;
  colors: Palette;
}) {
  const isDisabled = disabled || loading;
  const foregroundColor = secondary ? colors.accent : colors.onAccent;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: isDisabled, busy: loading }}
      disabled={isDisabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        secondary && styles.buttonSecondary,
        small && styles.buttonSmall,
        compact && styles.buttonCompact,
        isDisabled && styles.buttonDisabled,
        loading && { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
        pressed && !isDisabled && { opacity: 0.85, transform: [{ scale: 0.99 }] },
      ]}
    >
      {loading ? <ActivityIndicator size="small" color={foregroundColor} /> : null}
      <Text
        style={[
          styles.buttonText,
          secondary && styles.buttonTextSecondary,
          compact && styles.buttonTextCompact,
          { color: foregroundColor },
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}
