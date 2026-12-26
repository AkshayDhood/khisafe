import { memo, useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import type { Palette } from '../../theme/makeStyles';
import { formatPaise } from '../../utils/format';

export type CategoryShareItem = {
  id: string;
  name: string;
  amountPaise: number;
  color: string;
};

type Props = {
  items: CategoryShareItem[];
  selectedCategoryId: string | null;
  onSelectCategory: (categoryId: string | null) => void;
  onDrillDown?: (categoryId: string) => void;
  hideAmounts: boolean;
  colors: Palette;
  kindLabel?: string;
};

function CategoryBreakdownChart({
  items,
  selectedCategoryId,
  onSelectCategory,
  onDrillDown,
  hideAmounts,
  colors,
  kindLabel = 'expenses',
}: Props) {
  const positiveItems = useMemo(
    () => items.filter((item) => item.amountPaise > 0),
    [items],
  );
  const netRefundItems = useMemo(
    () => items.filter((item) => item.amountPaise < 0),
    [items],
  );
  const totalPositive = useMemo(
    () => positiveItems.reduce((sum, item) => sum + item.amountPaise, 0),
    [positiveItems],
  );

  if (items.length === 0) {
    return null;
  }

  const handleCategoryPress = (categoryId: string, isSelected: boolean) => {
    if (onDrillDown) {
      onDrillDown(categoryId);
      return;
    }
    onSelectCategory(isSelected ? null : categoryId);
  };

  return (
    <View style={chartStyles.container}>
      {/* Segmented proportional composition bar */}
      {totalPositive > 0 ? (
        <View style={[chartStyles.stackedTrack, { backgroundColor: colors.surfaceAlt }]}>
          {positiveItems.map((item) => {
            const share = item.amountPaise / totalPositive;
            const isSelected = selectedCategoryId === item.id;
            const isDimmed = selectedCategoryId !== null && !isSelected;
            return (
              <Pressable
                key={`seg-${item.id}`}
                accessibilityRole="button"
                accessibilityLabel={`${item.name} ${Math.round(share * 100)}%`}
                onPress={() => handleCategoryPress(item.id, isSelected)}
                style={{
                  flex: Math.max(0.02, share),
                  height: '100%',
                  backgroundColor: item.color,
                  opacity: isDimmed ? 0.3 : 1,
                }}
              />
            );
          })}
        </View>
      ) : null}

      {/* Interactive ranked rows */}
      <View style={chartStyles.list}>
        {positiveItems.map((item, index) => {
          const sharePct =
            totalPositive > 0 ? Math.round((item.amountPaise / totalPositive) * 100) : 0;
          const isSelected = selectedCategoryId === item.id;
          return (
            <Pressable
              key={item.id}
              accessibilityRole="button"
              accessibilityLabel={`${item.name}, ${sharePct}% of ${kindLabel}, view transactions`}
              accessibilityState={{ selected: isSelected }}
              onPress={() => handleCategoryPress(item.id, isSelected)}
              style={({ pressed }) => [
                chartStyles.row,
                index > 0 && {
                  borderTopWidth: StyleSheet.hairlineWidth,
                  borderTopColor: colors.border,
                },
                isSelected && {
                  backgroundColor: colors.accentSoft,
                  borderRadius: 12,
                  paddingHorizontal: 10,
                  marginHorizontal: -10,
                  borderTopWidth: 0,
                },
                pressed && { opacity: 0.78 },
              ]}
            >
              <View style={[chartStyles.swatch, { backgroundColor: item.color }]} />
              <View style={chartStyles.labelCol}>
                <Text style={[chartStyles.name, { color: colors.text }]} numberOfLines={1}>
                  {item.name}
                </Text>
                <Text style={[chartStyles.pct, { color: colors.muted }]}>
                  {sharePct}% of {kindLabel}
                </Text>
              </View>
              <View style={chartStyles.rightCol}>
                <View style={chartStyles.amountRow}>
                  <Text style={[chartStyles.amount, { color: colors.text }]}>
                    {formatPaise(item.amountPaise, hideAmounts)}
                  </Text>
                  {onDrillDown ? (
                    <MaterialCommunityIcons
                      name="chevron-right"
                      size={16}
                      color={colors.muted}
                    />
                  ) : null}
                </View>
              </View>
            </Pressable>
          );
        })}

        {netRefundItems.map((item) => (
          <Pressable
            key={item.id}
            accessibilityRole={onDrillDown ? 'button' : undefined}
            accessibilityLabel={`${item.name}, net refund`}
            disabled={!onDrillDown}
            onPress={() => onDrillDown?.(item.id)}
            style={({ pressed }) => [
              chartStyles.row,
              {
                borderTopWidth: StyleSheet.hairlineWidth,
                borderTopColor: colors.border,
              },
              pressed && onDrillDown ? { opacity: 0.78 } : null,
            ]}
          >
            <View style={[chartStyles.swatch, { backgroundColor: colors.positive }]} />
            <View style={chartStyles.labelCol}>
              <Text style={[chartStyles.name, { color: colors.text }]} numberOfLines={1}>
                {item.name}
              </Text>
              <Text style={[chartStyles.pct, { color: colors.positive }]}>Net refund</Text>
            </View>
            <View style={chartStyles.amountRow}>
              <Text style={[chartStyles.amount, { color: colors.positive }]}>
                {formatPaise(item.amountPaise, hideAmounts)}
              </Text>
              {onDrillDown ? (
                <MaterialCommunityIcons
                  name="chevron-right"
                  size={16}
                  color={colors.muted}
                />
              ) : null}
            </View>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

const chartStyles = StyleSheet.create({
  container: { gap: 12 },
  stackedTrack: {
    flexDirection: 'row',
    height: 12,
    borderRadius: 6,
    overflow: 'hidden',
    gap: 1.5,
  },
  list: { gap: 2 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 11,
  },
  swatch: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  labelCol: { flex: 1, minWidth: 0 },
  name: { fontSize: 13, fontWeight: '700' },
  pct: { fontSize: 11, marginTop: 2 },
  rightCol: { alignItems: 'flex-end' },
  amountRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  amount: { fontSize: 13, fontWeight: '800' },
});

export default memo(CategoryBreakdownChart);
