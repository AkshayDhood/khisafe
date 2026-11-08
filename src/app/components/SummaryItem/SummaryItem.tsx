import { Text, View, useColorScheme } from 'react-native';
import { DARK, LIGHT, makeStyles } from '../../../styles/makeStyles';
import MoneyAmount from '../MoneyAmount/MoneyAmount';

export default function SummaryItem({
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
  const styles = makeStyles(useColorScheme() === 'dark' ? DARK : LIGHT);
  return (
    <View style={styles.summaryItem}>
      <Text style={styles.summaryLabel}>{label}</Text>
      <MoneyAmount
        amountPaise={amountPaise}
        hideAmounts={hideAmounts}
        compact
        style={[styles.summaryValue, { color }]}
      />
    </View>
  );
}
