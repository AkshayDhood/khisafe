import { Pressable, Text, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import type { ComponentProps } from 'react';
import { type Palette, makeStyles } from '../../../shared/theme/makeStyles';

export type SettingsCategoryIconName = ComponentProps<typeof MaterialCommunityIcons>['name'];

export default function SettingsCategoryCard({
  icon,
  title,
  description,
  onPress,
  styles,
  colors,
}: {
  icon: SettingsCategoryIconName;
  title: string;
  description: string;
  onPress: () => void;
  styles: ReturnType<typeof makeStyles>;
  colors: Palette;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityHint={description}
      onPress={onPress}
      style={({ pressed }) => [
        styles.card,
        {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 14,
          minHeight: 72,
          paddingVertical: 14,
          paddingHorizontal: 16,
        },
        pressed && { opacity: 0.85, transform: [{ scale: 0.99 }] },
      ]}
    >
      <View
        style={{
          width: 42,
          height: 42,
          borderRadius: 13,
          backgroundColor: colors.accentSoft,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <MaterialCommunityIcons name={icon} size={22} color={colors.accent} />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text
          style={{
            fontSize: 15,
            fontWeight: '700',
            color: colors.text,
          }}
        >
          {title}
        </Text>
        <Text style={styles.smallMuted} numberOfLines={2}>
          {description}
        </Text>
      </View>
      <MaterialCommunityIcons name="chevron-right" size={22} color={colors.muted} />
    </Pressable>
  );
}
