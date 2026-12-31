import { memo } from 'react';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Pressable, Text, View } from 'react-native';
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
      style={({ pressed }) => [styles.tabButton, pressed && !disabled && { opacity: 0.78 }]}
      disabled={disabled}
      onPress={() => {
        if (!selected) onPress();
      }}
    >
      <View
        key={selected ? 'selected' : 'inactive'}
        collapsable={false}
        style={[styles.tabIconWrap, selected ? styles.tabIconWrapSelected : null]}
      >
        <MaterialCommunityIcons
          name={icon as never}
          size={21}
          color={selected ? colors.accent : colors.muted}
        />
      </View>
      <Text numberOfLines={1} style={[styles.tabLabel, selected && styles.tabSelected]}>
        {label}
      </Text>
    </Pressable>
  );
}

export default memo(TabButton);
