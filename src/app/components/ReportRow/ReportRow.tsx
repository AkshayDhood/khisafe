import { Text, View } from 'react-native';
import { makeStyles } from '../../../shared/theme/makeStyles';
import MoneyAmount from '../../../shared/components/MoneyAmount/MoneyAmount';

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
