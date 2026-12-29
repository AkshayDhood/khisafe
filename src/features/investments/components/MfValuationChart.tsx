import { memo, useMemo, useState } from 'react';
import { type LayoutChangeEvent, Pressable, StyleSheet, Text, View } from 'react-native';
import type { Palette } from '../../../shared/theme/makeStyles';
import type { MutualFundValuation } from '../../../shared/types/domain';
import { formatDisplayDate } from '../../../shared/utils/dates';
import { formatPaise, formatPaiseCompact } from '../../../shared/utils/format';

type Props = {
  valuations: MutualFundValuation[];
  hideAmounts: boolean;
  colors: Palette;
  height?: number;
};

function MfValuationChart({ valuations, hideAmounts, colors, height = 124 }: Props) {
  const [width, setWidth] = useState(0);
  const chronological = useMemo(
    () =>
      [...valuations].sort(
        (a, b) =>
          a.valuationDate.localeCompare(b.valuationDate) || a.createdAt.localeCompare(b.createdAt),
      ),
    [valuations],
  );
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);

  const { minValue, maxValue } = useMemo(() => {
    if (chronological.length === 0) return { minValue: 0, maxValue: 0 };
    let min = chronological[0]!.currentValuePaise;
    let max = chronological[0]!.currentValuePaise;
    for (const v of chronological) {
      if (v.currentValuePaise < min) min = v.currentValuePaise;
      if (v.currentValuePaise > max) max = v.currentValuePaise;
    }
    return { minValue: min, maxValue: max };
  }, [chronological]);

  const handleLayout = (event: LayoutChangeEvent) => {
    const nextWidth = event.nativeEvent.layout.width;
    if (nextWidth > 0 && Math.abs(nextWidth - width) > 0.5) {
      setWidth(nextWidth);
    }
  };

  const points = useMemo(() => {
    if (hideAmounts || width <= 0 || chronological.length === 0) return [];
    const padX = 18;
    const padTop = 14;
    const padBottom = 14;
    const usableW = Math.max(1, width - padX * 2);
    const usableH = Math.max(1, height - padTop - padBottom);
    const range = maxValue - minValue;
    const stepX = chronological.length > 1 ? usableW / (chronological.length - 1) : 0;

    return chronological.map((val, index) => {
      const x = chronological.length > 1 ? padX + stepX * index : width / 2;
      const ratio = range > 0 ? (val.currentValuePaise - minValue) / range : 0.5;
      const y = padTop + usableH * (1 - ratio);
      return { x, y, val, index };
    });
  }, [chronological, height, hideAmounts, maxValue, minValue, width]);

  if (chronological.length === 0) {
    return null;
  }

  if (hideAmounts) {
    return (
      <View style={[chartStyles.privacyBox, { backgroundColor: colors.surfaceAlt }]}>
        <Text style={[chartStyles.privacyText, { color: colors.muted }]}>
          Valuation chart hidden while amounts are private.
        </Text>
      </View>
    );
  }

  const activeIndex =
    selectedIndex !== null && selectedIndex >= 0 && selectedIndex < chronological.length
      ? selectedIndex
      : chronological.length - 1;
  const activePoint = chronological[activeIndex]!;
  const returnPaise = activePoint.currentValuePaise - activePoint.totalInvestedPaise;
  const returnPct =
    activePoint.totalInvestedPaise > 0 ? (returnPaise / activePoint.totalInvestedPaise) * 100 : 0;
  const returnSign = returnPaise > 0 ? '+' : '';
  const returnColor =
    returnPaise > 0 ? colors.positive : returnPaise < 0 ? colors.danger : colors.muted;
  const strokeColor = colors.positive;

  const firstLabel = formatDisplayDate(chronological[0]!.valuationDate);
  const lastLabel = formatDisplayDate(chronological[chronological.length - 1]!.valuationDate);

  return (
    <View style={chartStyles.container}>
      <View style={[chartStyles.headerRow, { backgroundColor: colors.surfaceAlt }]}>
        <View style={chartStyles.headerLeft}>
          <Text style={[chartStyles.headerDate, { color: colors.muted }]}>
            {formatDisplayDate(activePoint.valuationDate)}
          </Text>
          <Text style={[chartStyles.headerValue, { color: colors.text }]}>
            {formatPaise(activePoint.currentValuePaise, false)}
          </Text>
        </View>
        <Text style={[chartStyles.headerReturn, { color: returnColor }]}>
          {`${returnSign}${returnPct.toFixed(1)}%`}
        </Text>
      </View>

      <View style={[chartStyles.canvas, { height }]} onLayout={handleLayout}>
        {[0, 0.5, 1].map((fraction) => (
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

        {points.map(({ x, y, val, index }) => {
          const isSelected = index === activeIndex;
          const size = isSelected ? 12 : 8;
          return (
            <Pressable
              key={val.id}
              accessibilityRole="button"
              accessibilityLabel={`${formatDisplayDate(val.valuationDate)}: ${formatPaiseCompact(val.currentValuePaise, false)}`}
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

      <View style={chartStyles.axisRow}>
        <Text style={[chartStyles.axisLabel, { color: colors.muted }]} numberOfLines={1}>
          {firstLabel}
        </Text>
        {chronological.length > 1 ? (
          <Text style={[chartStyles.axisLabel, { color: colors.muted }]} numberOfLines={1}>
            {lastLabel}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

const chartStyles = StyleSheet.create({
  container: { gap: 8, marginBottom: 10 },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  headerLeft: { gap: 2 },
  headerDate: { fontSize: 11, fontWeight: '600' },
  headerValue: { fontSize: 15, fontWeight: '800', fontVariant: ['tabular-nums'] },
  headerReturn: { fontSize: 13, fontWeight: '700', fontVariant: ['tabular-nums'] },
  canvas: { position: 'relative', width: '100%' },
  gridLine: {
    position: 'absolute',
    left: 0,
    right: 0,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  axisRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
  },
  axisLabel: { fontSize: 11, fontWeight: '600' },
  privacyBox: {
    borderRadius: 12,
    paddingVertical: 18,
    paddingHorizontal: 14,
    alignItems: 'center',
    marginBottom: 10,
  },
  privacyText: { fontSize: 12, textAlign: 'center' },
});

export default memo(MfValuationChart);
