import { memo } from 'react';
import { Text, View } from 'react-native';
import { makeStyles } from '../../theme/makeStyles';
import { useTheme } from '../../theme/ThemeProvider';
import MoneyAmount from '../MoneyAmount/MoneyAmount';

function SummaryItem({
  label,
  amountPaise,
  hideAmounts,
  color,
}: {
  label: string;
  amountPaise: number;
  hideAmounts: boolean;
  color: string;
}) {
  const { colors } = useTheme();
  const styles = makeStyles(colors);
  return (
    <View style={styles.summaryItem}>
      <Text style={styles.summaryLabel}>{label}</Text>
      <MoneyAmount
        amountPaise={amountPaise}
        hideAmounts={hideAmounts}
        compact
        align="start"
        style={[styles.summaryValue, { color }]}
      />
    </View>
  );
}

export default memo(SummaryItem);
