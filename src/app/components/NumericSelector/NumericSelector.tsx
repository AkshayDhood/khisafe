import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Pressable, Text, TextInput, View } from 'react-native';
import type { Palette, makeStyles } from '../../../shared/theme/makeStyles';

export function clampNumericSelectorValue(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

export function sanitizeNumericSelectorInput(text: string, min: number, max: number): string {
  const digits = text.replace(/\D/g, '');
  if (!digits) return '';
  const parsed = Number(digits);
  if (!Number.isSafeInteger(parsed)) return String(max);
  if (parsed > max) return String(max);
  if (parsed < min && digits.length >= String(min).length && parsed === 0) return String(min);
  return String(parsed);
}

export default function NumericSelector({
  value,
  onChange,
  min,
  max,
  label,
  unitLabel,
  colors,
  styles,
}: {
  value: string;
  onChange: (value: string) => void;
  min: number;
  max: number;
  label: string;
  unitLabel?: string;
  colors: Palette;
  styles: ReturnType<typeof makeStyles>;
}) {
  const parsed = /^\d+$/.test(value.trim()) ? Number(value.trim()) : null;
  const hasValidValue = parsed !== null && parsed >= min && parsed <= max;
  const canDecrement = parsed === null ? true : parsed > min;
  const canIncrement = parsed === null ? true : parsed < max;

  const handleStep = (delta: number) => {
    if (parsed === null) {
      onChange(String(min));
      return;
    }
    const next = clampNumericSelectorValue(parsed + delta, min, max);
    onChange(String(next));
  };

  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 10,
      }}
    >
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          borderRadius: 12,
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.surface,
          overflow: 'hidden',
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Decrease ${label}`}
          disabled={!canDecrement}
          onPress={() => handleStep(-1)}
          style={{
            width: 40,
            height: 40,
            alignItems: 'center',
            justifyContent: 'center',
            opacity: canDecrement ? 1 : 0.35,
          }}
        >
          <MaterialCommunityIcons name="minus" size={18} color={colors.text} />
        </Pressable>
        <TextInput
          value={value}
          onChangeText={(text) => onChange(sanitizeNumericSelectorInput(text, min, max))}
          keyboardType="numeric"
          accessibilityLabel={label}
          placeholder={`${min}–${max}`}
          placeholderTextColor={colors.muted}
          style={{
            minWidth: 52,
            height: 40,
            textAlign: 'center',
            color: colors.text,
            fontSize: 15,
            fontWeight: '700',
            borderLeftWidth: 1,
            borderRightWidth: 1,
            borderColor: colors.border,
            paddingHorizontal: 8,
          }}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Increase ${label}`}
          disabled={!canIncrement}
          onPress={() => handleStep(1)}
          style={{
            width: 40,
            height: 40,
            alignItems: 'center',
            justifyContent: 'center',
            opacity: canIncrement ? 1 : 0.35,
          }}
        >
          <MaterialCommunityIcons name="plus" size={18} color={colors.text} />
        </Pressable>
      </View>
      <Text style={[styles.smallMuted, { flex: 1 }]}>
        {hasValidValue && unitLabel ? `${parsed} ${unitLabel}` : `Choose ${min}–${max}`}
      </Text>
    </View>
  );
}
