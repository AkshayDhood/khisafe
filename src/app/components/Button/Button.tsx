import { Pressable, Text } from 'react-native';
import type { Palette } from '../../../styles/makeStyles';
import { makeStyles } from '../../../styles/makeStyles';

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
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.button,
        secondary && styles.buttonSecondary,
        small && styles.buttonSmall,
        compact && styles.buttonCompact,
        disabled && styles.buttonDisabled,
      ]}
    >
      <Text
        style={[
          styles.buttonText,
          secondary && styles.buttonTextSecondary,
          compact && styles.buttonTextCompact,
          { color: secondary ? colors.accent : '#FFFFFF' },
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}
