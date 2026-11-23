import { Pressable, Text } from 'react-native';
import { makeStyles } from '../../theme/makeStyles';

export default function Chip({
  label,
  selected,
  onPress,
  styles,
  disabled = false,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  styles: ReturnType<typeof makeStyles>;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={disabled ? undefined : onPress}
      style={[styles.chip, selected && styles.chipSelected, disabled && { opacity: 0.6 }]}
    >
      <Text style={[styles.chipText, selected && styles.chipTextSelected]}>{label}</Text>
    </Pressable>
  );
}
