import { memo } from 'react';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Pressable, Text, View } from 'react-native';
import type { Palette } from '../../../shared/theme/makeStyles';
import { makeStyles } from '../../../shared/theme/makeStyles';
import type { InvestmentActivity } from '../../../shared/types/domain';
import { formatDisplayDate } from '../../../shared/utils/dates';
import { formatPaise } from '../../../shared/utils/format';
import { investmentActivityLabel } from '../services/recurringDeposits';
import { makeInvestmentStyles } from '../utils/investmentStyles';

function InvestmentActivityRow({
  activity,
  hideAmounts,
  colors,
  styles,
  featureStyles,
  onPress,
  index,
}: {
  activity: InvestmentActivity;
  hideAmounts: boolean;
  colors: Palette;
  styles: ReturnType<typeof makeStyles>;
  featureStyles: ReturnType<typeof makeInvestmentStyles>;
  onPress: (activity: InvestmentActivity) => void;
  index?: number;
}) {
  const iconName =
    activity.module === 'fd'
      ? 'bank-outline'
      : activity.module === 'mf'
        ? 'chart-pie'
        : 'calendar-sync-outline';
  const moduleTint =
    activity.module === 'fd'
      ? { bg: colors.accentSoft, fg: colors.accent }
      : activity.module === 'mf'
        ? { bg: colors.positiveSoft, fg: colors.positive }
        : { bg: colors.warningSoft, fg: colors.warning };

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={investmentActivityLabel(activity)}
      style={({ pressed }) => [
        featureStyles.depositCard,
        index === 0 && featureStyles.depositCardFirst,
        { paddingVertical: 12 },
        pressed && { opacity: 0.72 },
      ]}
      onPress={() => onPress(activity)}
    >
      <View style={featureStyles.depositHeader}>
        <View style={[featureStyles.itemIcon, { backgroundColor: moduleTint.bg }]}>
          <MaterialCommunityIcons name={iconName} size={20} color={moduleTint.fg} />
        </View>
        <View style={featureStyles.depositName}>
          <Text numberOfLines={1} style={styles.rowTitle}>
            {investmentActivityLabel(activity)}
          </Text>
          <Text style={styles.smallMuted}>{formatDisplayDate(activity.activityDate)}</Text>
        </View>
        {activity.amountPaise != null ? (
          <Text style={[styles.rowTitle, { fontVariant: ['tabular-nums'] }]}>
            {formatPaise(activity.amountPaise, hideAmounts)}
          </Text>
        ) : (
          <MaterialCommunityIcons name="chevron-right" size={18} color={colors.muted} />
        )}
      </View>
    </Pressable>
  );
}

export default memo(InvestmentActivityRow);
