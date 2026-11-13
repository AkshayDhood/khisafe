import { Text, View } from 'react-native';
import { makeStyles } from '../../../shared/theme/makeStyles';
import MoneyAmount from '../../../shared/components/MoneyAmount/MoneyAmount';

export default function ReportStat({
  label,
  amountPaise,
  hideAmounts,
  color,
  styles,
}: {
  label: string;
  amountPaise: number;
  hideAmounts: boolean;
  color: string;
  styles: ReturnType<typeof makeStyles>;
}) {
  return (
    <View style={styles.reportStat}>
      <Text style={styles.reportStatLabel}>{label}</Text>
      <MoneyAmount
        amountPaise={amountPaise}
        hideAmounts={hideAmounts}
        style={[styles.reportStatValue, { color }]}
      />
    </View>
  );
}
