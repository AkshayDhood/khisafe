import { memo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { Palette } from '../../../shared/theme/makeStyles';
import type { LoanStatus } from '../services/loanPresentation';

export const LoanStatusBadge = memo(function LoanStatusBadge({
  status,
  colors,
}: {
  status: LoanStatus;
  colors: Palette;
}) {
  const palette =
    status === 'settled'
      ? { bg: colors.positiveSoft, fg: colors.positive, label: 'Settled' }
      : status === 'overdue'
        ? { bg: colors.dangerSoft, fg: colors.danger, label: 'Overdue' }
        : { bg: colors.accentSoft, fg: colors.accent, label: 'Active' };

  return (
    <View style={[badgeStyles.pill, { backgroundColor: palette.bg }]}>
      <View style={[badgeStyles.dot, { backgroundColor: palette.fg }]} />
      <Text style={[badgeStyles.text, { color: palette.fg }]}>{palette.label}</Text>
    </View>
  );
});

export const LoanDirectionBadge = memo(function LoanDirectionBadge({
  direction,
  colors,
}: {
  direction: 'lent' | 'borrowed';
  colors: Palette;
}) {
  const isLent = direction === 'lent';
  const bg = isLent ? colors.positiveSoft : colors.warningSoft;
  const fg = isLent ? colors.positive : colors.warning;
  return (
    <View style={[badgeStyles.pill, { backgroundColor: bg }]}>
      <Text style={[badgeStyles.text, { color: fg }]}>{isLent ? 'Lent' : 'Borrowed'}</Text>
    </View>
  );
});

const badgeStyles = StyleSheet.create({
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  text: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.2,
  },
});
