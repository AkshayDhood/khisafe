import { memo, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { Palette } from '../../../shared/theme/makeStyles';
import { formatPaise } from '../../../shared/utils/format';

export type AllocationChartItem = {
  id: string;
  label: string;
  shortLabel: string;
  valuePaise: number;
  color: string;
};

type ArcSegment = {
  key: string;
  id: string;
  color: string;
  startDeg: number;
  sweepDeg: number;
};

const DONUT_SIZE = 128;
const STROKE_WIDTH = 16;

function buildArcSegments(items: AllocationChartItem[], total: number): ArcSegment[] {
  if (total <= 0) return [];
  const arcs: ArcSegment[] = [];
  let cursor = 0;

  for (const item of items) {
    if (item.valuePaise <= 0) continue;
    const rawSweep = (item.valuePaise / total) * 360;
    const clampedSweep = Math.min(360, rawSweep);
    if (clampedSweep <= 0) continue;

    // Split arcs > 180deg into two sub-arcs so the half-clip ring renders accurately.
    if (clampedSweep > 180) {
      arcs.push({
        key: `${item.id}-a`,
        id: item.id,
        color: item.color,
        startDeg: cursor,
        sweepDeg: 180,
      });
      arcs.push({
        key: `${item.id}-b`,
        id: item.id,
        color: item.color,
        startDeg: cursor + 180,
        sweepDeg: clampedSweep - 180,
      });
    } else {
      arcs.push({
        key: item.id,
        id: item.id,
        color: item.color,
        startDeg: cursor,
        sweepDeg: clampedSweep,
      });
    }
    cursor += clampedSweep;
  }

  return arcs;
}

function PortfolioAllocationChart({
  items,
  totalPaise,
  hideAmounts,
  colors,
}: {
  items: AllocationChartItem[];
  totalPaise: number;
  hideAmounts: boolean;
  colors: Palette;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const positiveItems = useMemo(() => items.filter((item) => item.valuePaise > 0), [items]);
  const safeTotal = useMemo(
    () => (totalPaise > 0 ? totalPaise : positiveItems.reduce((sum, i) => sum + i.valuePaise, 0)),
    [positiveItems, totalPaise],
  );
  const arcs = useMemo(
    () => buildArcSegments(positiveItems, safeTotal),
    [positiveItems, safeTotal],
  );

  if (positiveItems.length === 0 || safeTotal <= 0) {
    return null;
  }

  const activeItem =
    selectedId && !hideAmounts ? positiveItems.find((item) => item.id === selectedId) : undefined;
  const centerLabel = activeItem ? activeItem.shortLabel : 'Total';
  const centerValue = activeItem ? activeItem.valuePaise : safeTotal;
  const innerSize = DONUT_SIZE - STROKE_WIDTH * 2;

  const toggleSelect = (id: string) => {
    if (hideAmounts) return;
    setSelectedId((current) => (current === id ? null : id));
  };

  return (
    <View style={chartStyles.row}>
      <View style={chartStyles.donutWrap}>
        {/* Base neutral ring */}
        <View
          style={[
            chartStyles.baseRing,
            {
              width: DONUT_SIZE,
              height: DONUT_SIZE,
              borderRadius: DONUT_SIZE / 2,
              borderWidth: STROKE_WIDTH,
              borderColor: hideAmounts ? colors.border : colors.surfaceAlt,
            },
          ]}
        />

        {/* Proportional colored segments (omitted completely in privacy mode) */}
        {!hideAmounts
          ? arcs.map((arc) => {
              const isDimmed = selectedId !== null && selectedId !== arc.id;
              return (
                <View
                  key={arc.key}
                  pointerEvents="none"
                  style={[
                    chartStyles.arcContainer,
                    {
                      width: DONUT_SIZE,
                      height: DONUT_SIZE,
                      opacity: isDimmed ? 0.28 : 1,
                      transform: [{ rotate: `${arc.startDeg}deg` }],
                    },
                  ]}
                >
                  <View style={chartStyles.rightHalfClip}>
                    <View
                      style={[
                        chartStyles.semiCircle,
                        {
                          borderLeftColor: arc.color,
                          borderTopColor: arc.color,
                          transform: [{ rotate: `${arc.sweepDeg - 45}deg` }],
                        },
                      ]}
                    />
                  </View>
                </View>
              );
            })
          : null}

        {/* Inner hole with total or selected category value */}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            activeItem ? 'Show total portfolio value' : 'Portfolio allocation center total'
          }
          onPress={() => setSelectedId(null)}
          style={[
            chartStyles.centerHole,
            {
              width: innerSize,
              height: innerSize,
              borderRadius: innerSize / 2,
              backgroundColor: colors.surface,
            },
          ]}
        >
          <Text style={[chartStyles.centerLabel, { color: colors.muted }]} numberOfLines={1}>
            {centerLabel}
          </Text>
          <Text
            style={[chartStyles.centerValue, { color: colors.text }]}
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.6}
          >
            {hideAmounts ? '••••' : formatPaise(centerValue, false)}
          </Text>
        </Pressable>
      </View>

      <View style={chartStyles.legend}>
        {positiveItems.map((item) => {
          const share = safeTotal > 0 ? (item.valuePaise / safeTotal) * 100 : 0;
          const isSelected = !hideAmounts && selectedId === item.id;
          return (
            <Pressable
              key={item.id}
              accessibilityRole="button"
              accessibilityState={{ selected: isSelected }}
              accessibilityLabel={
                hideAmounts
                  ? `${item.label}, percentage hidden`
                  : `${item.label}, ${share.toFixed(1)}%`
              }
              disabled={hideAmounts}
              onPress={() => toggleSelect(item.id)}
              style={({ pressed }) => [
                chartStyles.legendItem,
                isSelected && { backgroundColor: colors.surfaceAlt, borderRadius: 10 },
                pressed && !hideAmounts && { opacity: 0.72 },
              ]}
            >
              <View
                style={[
                  chartStyles.dot,
                  { backgroundColor: hideAmounts ? colors.border : item.color },
                ]}
              />
              <Text style={[chartStyles.legendLabel, { color: colors.text }]} numberOfLines={1}>
                {item.label}
              </Text>
              <Text style={[chartStyles.legendPct, { color: colors.muted }]}>
                {hideAmounts ? '••%' : `${share.toFixed(1)}%`}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const chartStyles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    marginTop: 4,
  },
  donutWrap: {
    width: DONUT_SIZE,
    height: DONUT_SIZE,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  baseRing: {
    position: 'absolute',
  },
  arcContainer: {
    position: 'absolute',
    left: 0,
    top: 0,
  },
  rightHalfClip: {
    position: 'absolute',
    left: DONUT_SIZE / 2,
    top: 0,
    width: DONUT_SIZE / 2,
    height: DONUT_SIZE,
    overflow: 'hidden',
  },
  semiCircle: {
    position: 'absolute',
    left: -DONUT_SIZE / 2,
    top: 0,
    width: DONUT_SIZE,
    height: DONUT_SIZE,
    borderRadius: DONUT_SIZE / 2,
    borderWidth: STROKE_WIDTH,
    borderRightColor: 'transparent',
    borderBottomColor: 'transparent',
  },
  centerHole: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 8,
  },
  centerLabel: {
    fontSize: 10,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.3,
  },
  centerValue: {
    fontSize: 13,
    fontWeight: '800',
    marginTop: 2,
    fontVariant: ['tabular-nums'],
  },
  legend: {
    flex: 1,
    minWidth: 0,
    gap: 4,
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 7,
    paddingHorizontal: 8,
  },
  dot: {
    width: 9,
    height: 9,
    borderRadius: 4.5,
  },
  legendLabel: {
    flex: 1,
    minWidth: 0,
    fontSize: 12,
    fontWeight: '700',
  },
  legendPct: {
    fontSize: 12,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
});

export default memo(PortfolioAllocationChart);
