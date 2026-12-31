import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Pressable, View } from 'react-native';
import type { Palette, makeStyles } from '../../theme/makeStyles';

export default function HeaderActions({
  styles,
  colors,
  onSearch,
  onOpenVault,
  onOpenSettings,
}: {
  styles: ReturnType<typeof makeStyles>;
  colors: Palette;
  onSearch?: () => void;
  onOpenVault: () => void;
  onOpenSettings: () => void;
}) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      {onSearch ? (
        <Pressable
          style={({ pressed }) => [styles.headerIcon, pressed && { opacity: 0.72 }]}
          onPress={onSearch}
          accessibilityRole="button"
          accessibilityLabel="Search"
          hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
        >
          <MaterialCommunityIcons name="magnify" size={22} color={colors.text} />
        </Pressable>
      ) : null}
      <Pressable
        style={({ pressed }) => [styles.headerIcon, pressed && { opacity: 0.72 }]}
        onPress={onOpenVault}
        accessibilityRole="button"
        accessibilityLabel="Vault"
        hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
      >
        <MaterialCommunityIcons name="shield-lock-outline" size={21} color={colors.text} />
      </Pressable>
      <Pressable
        style={({ pressed }) => [styles.headerIcon, pressed && { opacity: 0.72 }]}
        onPress={onOpenSettings}
        accessibilityRole="button"
        accessibilityLabel="Settings"
        hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
      >
        <MaterialCommunityIcons name="cog-outline" size={21} color={colors.text} />
      </Pressable>
    </View>
  );
}
