import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Pressable, Text, useColorScheme } from 'react-native';
import { DARK, LIGHT, makeStyles } from '../../../styles/makeStyles';

export default function TabButton({
  label,
  icon,
  selected,
  onPress,
  styles,
}: {
  label: string;
  icon: string;
  selected: boolean;
  onPress: () => void;
  styles: ReturnType<typeof makeStyles>;
}) {
  const colors = useColorScheme() === 'dark' ? DARK : LIGHT;
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityState={{ selected }}
      style={styles.tabButton}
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
