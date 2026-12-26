import { memo, useMemo, useState } from 'react';
import { type LayoutChangeEvent, Pressable, StyleSheet, Text, View } from 'react-native';
import type { Palette } from '../../theme/makeStyles';
import { formatPaiseCompact } from '../../utils/format';

export type TrendPoint = {
  label: string;
  amount: number;
};

type Props = {
  data: TrendPoint[];
  hideAmounts: boolean;
  colors: Palette;
  height?: number;
  lineColor?: string;
  compact?: boolean;
};

function SpendingTrendChart({
  data,
  hideAmounts,
  colors,
  height = 112,
  lineColor,
  compact = false,
}: Props) {
  const [width, setWidth] = useState(0);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(
    data.length > 0 ? data.length - 1 : null,
  );
  const strokeColor = lineColor ?? colors.accent;

  const maxValue = useMemo(() => {
    let max = 0;
    for (const point of data) {
      if (point.amount > max) max = point.amount;
    }
    return max;
  }, [data]);

  const handleLayout = (event: LayoutChangeEvent) => {
    const nextWidth = event.nativeEvent.layout.width;
    if (nextWidth > 0 && Math.abs(nextWidth - width) > 0.5) {
      setWidth(nextWidth);
    }
  };

  const points = useMemo(() => {
    if (width <= 0 || data.length === 0 || maxValue <= 0) return [];
    const padX = 18;
    const padTop = 14;
    const padBottom = 14;
    const usableW = Math.max(1, width - padX * 2);
    const usableH = Math.max(1, height - padTop - padBottom);
    const stepX = data.length > 1 ? usableW / (data.length - 1) : 0;

    return data.map((point, index) => {
      const clamped = Math.max(0, point.amount);
      const x = data.length > 1 ? padX + stepX * index : width / 2;
      const y = padTop + usableH * (1 - clamped / maxValue);
      return { x, y, point, index };
    });
  }, [data, height, maxValue, width]);

  if (data.length === 0 || maxValue <= 0) {
    return (
      <View style={chartStyles.emptyBox}>
        <Text style={[chartStyles.emptyText, { color: colors.muted }]}>
          No spending recorded yet for the selected trend window.
        </Text>
      </View>
    );
  }

  const activeIndex =
    selectedIndex !== null && selectedIndex >= 0 && selectedIndex < data.length
      ? selectedIndex
      : data.length - 1;
  const activePoint = data[activeIndex]!;

  return (
    <View style={chartStyles.container}>
      {!compact ? (
        <View style={chartStyles.headerRow}>
          <Text style={[chartStyles.headerLabel, { color: colors.muted }]}>
            {activePoint.label} spending
          </Text>
          <Text style={[chartStyles.headerValue, { color: colors.text }]}>
            {formatPaiseCompact(activePoint.amount, hideAmounts)}
          </Text>
        </View>
      ) : null}

      <View style={[chartStyles.canvas, { height }]} onLayout={handleLayout}>
        {[0.25, 0.625, 1].map((fraction) => (
          <View
            key={fraction}
            pointerEvents="none"
            style={[
              chartStyles.gridLine,
              {
                top: 14 + (height - 28) * fraction,
                borderTopColor: colors.border,
              },
            ]}
          />
        ))}

        {/* Connected segments */}
        {points.slice(0, -1).map((from, idx) => {
          const to = points[idx + 1]!;
          const dx = to.x - from.x;
          const dy = to.y - from.y;
          const length = Math.sqrt(dx * dx + dy * dy);
          const angle = Math.atan2(dy, dx);
          const midX = (from.x + to.x) / 2;
          const midY = (from.y + to.y) / 2;
          return (
            <View
              key={`seg-${idx}`}
              pointerEvents="none"
              style={{
                position: 'absolute',
                left: midX - length / 2,
                top: midY - 1.25,
                width: length,
                height: 2.5,
                borderRadius: 1.5,
                backgroundColor: strokeColor,
                transform: [{ rotate: `${angle}rad` }],
                opacity: 0.9,
              }}
            />
          );
        })}

        {/* Data point dots */}
        {points.map(({ x, y, point, index }) => {
          const isSelected = index === activeIndex;
          const size = isSelected ? 12 : 8;
          return (
            <Pressable
              key={`pt-${point.label}-${index}`}
              accessibilityRole="button"
              accessibilityLabel={`${point.label}: ${formatPaiseCompact(point.amount, hideAmounts)}`}
              accessibilityState={{ selected: isSelected }}
              hitSlop={{ top: 14, bottom: 14, left: 12, right: 12 }}
              onPress={() => setSelectedIndex(index)}
              style={{
                position: 'absolute',
                left: x - size / 2,
                top: y - size / 2,
                width: size,
                height: size,
                borderRadius: size / 2,
                backgroundColor: isSelected ? strokeColor : colors.surface,
                borderWidth: 2,
                borderColor: strokeColor,
              }}
            />
          );
        })}
      </View>

      <View style={chartStyles.labelsRow}>
        {data.map((point, index) => {
          const isSelected = index === activeIndex;
          return (
            <Pressable
              key={`lbl-${point.label}-${index}`}
              onPress={() => setSelectedIndex(index)}
              style={chartStyles.labelWrap}
            >
              <Text
                style={[
                  chartStyles.axisLabel,
                  { color: isSelected ? colors.text : colors.muted },
                  isSelected && { fontWeight: '800' },
                ]}
                numberOfLines={1}
              >
                {point.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const chartStyles = StyleSheet.create({
  container: { gap: 6 },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: 2,
  },
  headerLabel: { fontSize: 12, fontWeight: '600' },
  headerValue: { fontSize: 15, fontWeight: '800' },
  canvas: { position: 'relative', width: '100%' },
  gridLine: {
    position: 'absolute',
    left: 0,
    right: 0,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  labelsRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 6,
  },
  labelWrap: { flex: 1, alignItems: 'center' },
  axisLabel: { fontSize: 11, fontWeight: '600' },
  emptyBox: { paddingVertical: 14, alignItems: 'center' },
  emptyText: { fontSize: 12, textAlign: 'center', lineHeight: 18 },
});

export default memo(SpendingTrendChart);
