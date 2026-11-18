import { Text, View } from 'react-native';
import type { Palette } from '../../../shared/theme/makeStyles';
import { makeInvestmentStyles } from '../utils/investmentStyles';

export default function InvestmentStatusTag({
  status,
  colors,
  styles,
}: {
  status: 'upcoming' | 'active' | 'matured' | 'closed_early' | 'reinvested' | 'closed' | 'paused';
  colors: Palette;
  styles: ReturnType<typeof makeInvestmentStyles>;
}) {
  const label =
    status === 'paused'
      ? 'Paused'
      : status === 'closed_early'
        ? 'Closed early'
        : status === 'closed'
          ? 'Closed'
          : status === 'reinvested'
            ? 'Reinvested'
            : status === 'upcoming'
              ? 'Upcoming'
              : status === 'matured'
                ? 'Matured'
                : 'Active';
  const completed =
    status === 'matured' ||
    status === 'closed_early' ||
    status === 'reinvested' ||
    status === 'closed';
  return (
    <View
      style={[
        styles.statusTag,
        { backgroundColor: completed ? colors.surfaceAlt : colors.accentSoft },
      ]}
    >
      <Text style={[styles.statusText, { color: completed ? colors.muted : colors.accent }]}>
        {label}
      </Text>
    </View>
  );
}
