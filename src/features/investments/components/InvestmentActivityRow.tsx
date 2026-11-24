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
  const style = {
    ...styles.recentActivityRow,
    borderTopWidth: index === 0 ? 0 : styles.recentActivityRow.borderTopWidth,
  };

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={investmentActivityLabel(activity)}
      style={style}
      onPress={() => onPress(activity)}
    >
      <View style={featureStyles.bankIcon}>
        <MaterialCommunityIcons
          name={
            activity.module === 'fd'
              ? 'bank-outline'
              : activity.module === 'mf'
                ? 'chart-pie'
                : 'calendar-sync-outline'
          }
          size={22}
          color={colors.accent}
        />
      </View>
      <View style={[featureStyles.flex, { marginLeft: 12 }]}>
        <Text numberOfLines={1} style={styles.rowTitle}>
          {investmentActivityLabel(activity)}
        </Text>
        <Text style={styles.smallMuted}>{formatDisplayDate(activity.activityDate)}</Text>
      </View>
      {activity.amountPaise != null ? (
        <Text style={styles.rowTitle}>{formatPaise(activity.amountPaise, hideAmounts)}</Text>
      ) : null}
    </Pressable>
  );
}

export default memo(InvestmentActivityRow);
