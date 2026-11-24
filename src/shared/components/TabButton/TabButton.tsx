import { memo } from 'react';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Pressable, Text } from 'react-native';
import { makeStyles } from '../../theme/makeStyles';
import { useTheme } from '../../theme/ThemeProvider';

function TabButton({
  label,
  icon,
  selected,
  onPress,
  styles,
  disabled = false,
}: {
  label: string;
  icon: string;
  selected: boolean;
  onPress: () => void;
  styles: ReturnType<typeof makeStyles>;
  disabled?: boolean;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityState={{ selected, disabled }}
      style={styles.tabButton}
      disabled={disabled}
      onPress={() => {
        if (!selected) onPress();
      }}
    >
      <MaterialCommunityIcons
        name={icon as never}
        size={21}
        color={selected ? colors.accent : colors.muted}
      />
      <Text style={[styles.tabLabel, selected && styles.tabSelected]}>{label}</Text>
    </Pressable>
  );
}

export default memo(TabButton);
