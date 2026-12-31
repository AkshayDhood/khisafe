import { Pressable, Text } from 'react-native';
import type { Palette } from '../../theme/makeStyles';
import { makeStyles } from '../../theme/makeStyles';

export default function Button({
  label,
  onPress,
  secondary = false,
  small = false,
  compact = false,
  disabled = false,
  styles,
  colors,
}: {
  label: string;
  onPress: () => void;
  secondary?: boolean;
  small?: boolean;
  compact?: boolean;
  disabled?: boolean;
  styles: ReturnType<typeof makeStyles>;
  colors: Palette;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        secondary && styles.buttonSecondary,
        small && styles.buttonSmall,
        compact && styles.buttonCompact,
        disabled && styles.buttonDisabled,
        pressed && !disabled && { opacity: 0.85, transform: [{ scale: 0.99 }] },
      ]}
    >
      <Text
        style={[
          styles.buttonText,
          secondary && styles.buttonTextSecondary,
          compact && styles.buttonTextCompact,
          { color: secondary ? colors.accent : colors.onAccent },
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}
