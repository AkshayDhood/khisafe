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
          minHeight: 74,
          paddingVertical: 14,
          paddingHorizontal: 16,
        },
        pressed && { opacity: 0.85, transform: [{ scale: 0.99 }] },
      ]}
    >
      <View
        style={{
          width: 44,
          height: 44,
          borderRadius: 14,
          backgroundColor: colors.accentSoft,
          borderWidth: 1,
          borderColor: colors.border,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <MaterialCommunityIcons name={icon} size={21} color={colors.accent} />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text
          style={{
            fontSize: 15,
            fontWeight: '700',
            color: colors.text,
            letterSpacing: -0.2,
          }}
        >
          {title}
        </Text>
        <Text style={styles.smallMuted} numberOfLines={2}>
          {description}
        </Text>
      </View>
      <View
        style={{
          width: 28,
          height: 28,
          borderRadius: 9,
          backgroundColor: colors.surfaceAlt,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <MaterialCommunityIcons name="chevron-right" size={18} color={colors.muted} />
      </View>
    </Pressable>
  );
}
