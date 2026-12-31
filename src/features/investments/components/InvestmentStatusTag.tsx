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
  const meta =
    status === 'active'
      ? { label: 'Active', bg: colors.positiveSoft, fg: colors.positive }
      : status === 'paused'
        ? { label: 'Paused', bg: colors.warningSoft, fg: colors.warning }
        : status === 'upcoming'
          ? { label: 'Upcoming', bg: colors.accentSoft, fg: colors.accent }
          : status === 'matured'
            ? { label: 'Matured', bg: colors.accentSoft, fg: colors.accent }
            : status === 'reinvested'
              ? { label: 'Reinvested', bg: colors.accentSoft, fg: colors.accent }
              : status === 'closed_early'
                ? { label: 'Closed early', bg: colors.surfaceAlt, fg: colors.muted }
                : { label: 'Closed', bg: colors.surfaceAlt, fg: colors.muted };

  return (
    <View style={[styles.statusTag, { backgroundColor: meta.bg }]}>
      <View style={[styles.statusDot, { backgroundColor: meta.fg }]} />
      <Text style={[styles.statusText, { color: meta.fg }]}>{meta.label}</Text>
    </View>
  );
}
