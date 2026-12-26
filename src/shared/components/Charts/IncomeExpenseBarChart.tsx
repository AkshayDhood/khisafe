import { memo, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { Palette } from '../../theme/makeStyles';
import { formatPaiseCompact } from '../../utils/format';

export type MonthlyCashFlowPoint = {
  label: string;
  incomePaise: number;
  expensePaise: number;
  netPaise?: number;
};

type Props = {
  data: MonthlyCashFlowPoint[];
  hideAmounts: boolean;
  colors: Palette;
  height?: number;
};

function IncomeExpenseBarChart({ data, hideAmounts, colors, height = 132 }: Props) {
  const [selectedIndex, setSelectedIndex] = useState<number | null>(
    data.length > 0 ? data.length - 1 : null,
  );

  const maxValue = useMemo(() => {
    let max = 0;
    for (const point of data) {
      if (point.incomePaise > max) max = point.incomePaise;
      if (point.expensePaise > max) max = point.expensePaise;
    }
    return max;
  }, [data]);

  if (data.length === 0 || maxValue <= 0) {
    return (
      <View style={chartStyles.emptyBox}>
        <Text style={[chartStyles.emptyText, { color: colors.muted }]}>
          Not enough income or expense data yet to plot monthly comparison.
        </Text>
      </View>
    );
  }

  const activeIndex =
    selectedIndex !== null && selectedIndex >= 0 && selectedIndex < data.length
      ? selectedIndex
      : data.length - 1;
  const activePoint = data[activeIndex]!;
  const netPaise = activePoint.netPaise ?? activePoint.incomePaise - activePoint.expensePaise;

  return (
    <View style={chartStyles.container}>
      {/* Selected month summary readout */}
      <View
        style={[
          chartStyles.readout,
          { backgroundColor: colors.surfaceAlt, borderColor: colors.border },
        ]}
      >
        <Text style={[chartStyles.readoutMonth, { color: colors.text }]}>{activePoint.label}</Text>
        <View style={chartStyles.readoutValues}>
          <View style={chartStyles.readoutItem}>
            <View style={[chartStyles.dot, { backgroundColor: colors.positive }]} />
            <Text style={[chartStyles.readoutAmount, { color: colors.text }]}>
              {formatPaiseCompact(activePoint.incomePaise, hideAmounts)}
            </Text>
          </View>
          <View style={chartStyles.readoutItem}>
            <View style={[chartStyles.dot, { backgroundColor: colors.danger }]} />
            <Text style={[chartStyles.readoutAmount, { color: colors.text }]}>
              {formatPaiseCompact(activePoint.expensePaise, hideAmounts)}
            </Text>
          </View>
          <Text
            style={[
              chartStyles.readoutNet,
              { color: netPaise < 0 ? colors.danger : colors.positive },
            ]}
          >
            {netPaise >= 0 ? '+' : ''}
            {formatPaiseCompact(netPaise, hideAmounts)}
          </Text>
        </View>
      </View>

      {/* Chart area */}
      <View style={[chartStyles.plotArea, { height }]}>
        {/* Subtle horizontal reference lines */}
        {[0, 0.5, 1].map((line) => (
          <View
            key={line}
            pointerEvents="none"
            style={[
              chartStyles.gridLine,
              {
                bottom: `${line * 100}%`,
                borderTopColor: colors.border,
              },
            ]}
          />
        ))}
        <View style={chartStyles.barsRow}>
          {data.map((point, index) => {
            const isSelected = index === activeIndex;
            const incomeRatio = Math.max(0, point.incomePaise) / maxValue;
            const expenseRatio = Math.max(0, point.expensePaise) / maxValue;
            const incomeHeight =
              point.incomePaise > 0 ? Math.max(4, incomeRatio * (height - 8)) : 0;
            const expenseHeight =
              point.expensePaise > 0 ? Math.max(4, expenseRatio * (height - 8)) : 0;
            return (
              <Pressable
                key={`${point.label}-${index}`}
                accessibilityRole="button"
                accessibilityLabel={`${point.label}: income ${formatPaiseCompact(point.incomePaise, hideAmounts)}, expenses ${formatPaiseCompact(point.expensePaise, hideAmounts)}`}
                accessibilityState={{ selected: isSelected }}
                onPress={() => setSelectedIndex(index)}
                style={chartStyles.barGroup}
              >
                <View style={chartStyles.pairWrap}>
                  <View
                    style={[
                      chartStyles.bar,
                      {
                        height: incomeHeight,
                        backgroundColor: colors.positive,
                        opacity: isSelected ? 1 : 0.45,
                      },
                    ]}
                  />
                  <View
                    style={[
                      chartStyles.bar,
                      {
                        height: expenseHeight,
                        backgroundColor: colors.danger,
                        opacity: isSelected ? 1 : 0.45,
                      },
                    ]}
                  />
                </View>
              </Pressable>
            );
          })}
        </View>
      </View>

      {/* X-axis labels */}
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
                  isSelected && chartStyles.axisLabelSelected,
                ]}
                numberOfLines={1}
              >
                {point.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {/* Legend */}
      <View style={chartStyles.legendRow}>
        <View style={chartStyles.legendItem}>
          <View style={[chartStyles.dot, { backgroundColor: colors.positive }]} />
          <Text style={[chartStyles.legendText, { color: colors.muted }]}>Income</Text>
        </View>
        <View style={chartStyles.legendItem}>
          <View style={[chartStyles.dot, { backgroundColor: colors.danger }]} />
          <Text style={[chartStyles.legendText, { color: colors.muted }]}>Expenses</Text>
        </View>
      </View>
    </View>
  );
}

const chartStyles = StyleSheet.create({
  container: { gap: 10 },
  readout: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  readoutMonth: { fontSize: 12, fontWeight: '800' },
  readoutValues: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  readoutItem: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  readoutAmount: { fontSize: 12, fontWeight: '700' },
  readoutNet: { fontSize: 11, fontWeight: '800' },
  dot: { width: 8, height: 8, borderRadius: 4 },
  plotArea: {
    position: 'relative',
    justifyContent: 'flex-end',
    marginTop: 4,
  },
  gridLine: {
    position: 'absolute',
    left: 0,
    right: 0,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  barsRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-around',
  },
  barGroup: {
    flex: 1,
    height: '100%',
    alignItems: 'center',
    justifyContent: 'flex-end',
    paddingHorizontal: 2,
  },
  pairWrap: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 3,
  },
  bar: {
    width: 10,
    borderTopLeftRadius: 4,
    borderTopRightRadius: 4,
    borderBottomLeftRadius: 1,
    borderBottomRightRadius: 1,
  },
  labelsRow: {
    flexDirection: 'row',
    justifyContent: 'space-around',
  },
  labelWrap: { flex: 1, alignItems: 'center' },
  axisLabel: { fontSize: 11, fontWeight: '600' },
  axisLabelSelected: { fontWeight: '800' },
  legendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 18,
    paddingTop: 2,
  },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  legendText: { fontSize: 11, fontWeight: '600' },
  emptyBox: { paddingVertical: 18, alignItems: 'center' },
  emptyText: { fontSize: 12, textAlign: 'center', lineHeight: 18 },
});

export default memo(IncomeExpenseBarChart);
