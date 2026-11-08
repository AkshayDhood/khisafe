import { Text, View } from 'react-native';
import { makeStyles } from '../../../styles/makeStyles';
import MoneyAmount from '../MoneyAmount/MoneyAmount';

export default function ReportRow({
  label,
  amountPaise,
  hideAmounts,
  styles,
}: {
  label: string;
  amountPaise: number;
  hideAmounts: boolean;
  styles: ReturnType<typeof makeStyles>;
}) {
  return (
    <View style={styles.reportRow}>
      <Text style={styles.rowTitle}>{label}</Text>
      <MoneyAmount amountPaise={amountPaise} hideAmounts={hideAmounts} style={styles.amount} />
    </View>
  );
}
