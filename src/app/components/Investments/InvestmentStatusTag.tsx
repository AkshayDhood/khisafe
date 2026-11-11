import { Text, View } from 'react-native';
import type { Palette } from '../../../theme/makeStyles';
import { makeInvestmentStyles } from '../../../components/Investments/investmentStyles';

export default function InvestmentStatusTag({
  status,
  colors,
  styles,
}: {
  status: 'upcoming' | 'active' | 'matured' | 'closed_early' | 'reinvested';
  colors: Palette;
  styles: ReturnType<typeof makeInvestmentStyles>;
}) {
  const label =
    status === 'closed_early'
      ? 'Closed early'
      : status === 'reinvested'
        ? 'Reinvested'
        : status === 'upcoming'
          ? 'Upcoming'
          : status === 'matured'
            ? 'Matured'
            : 'Active';
  const completed = status === 'matured' || status === 'closed_early' || status === 'reinvested';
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
