import { Text, View } from 'react-native';
import { calculatePercentage } from '../../../features/budgets/helpers/budgetPresentation';
import type { Palette } from '../../../shared/theme/makeStyles';
import { makeStyles } from '../../../shared/theme/makeStyles';
import MoneyAmount from '../../../shared/components/MoneyAmount/MoneyAmount';

export default function OverallBudgetRow({
  title,
  spentPaise,
  amountPaise,
  hideAmounts,
  styles,
  colors,
}: {
  title: string;
  spentPaise: number;
  amountPaise: number;
  hideAmounts: boolean;
  styles: ReturnType<typeof makeStyles>;
  colors: Palette;
}) {
  const percentUsed = calculatePercentage(spentPaise, amountPaise);
  const exceeded = spentPaise > amountPaise;
  const remainingPaise = Math.max(0, amountPaise - spentPaise);

  const ratio = percentUsed / 100;

  return (
    <View style={styles.budgetRow}>
      <View style={styles.rowBetween}>
        <Text style={styles.rowTitle}>{title}</Text>
        <Text
          style={[
            styles.smallMuted,
            exceeded
              ? styles.negative
              : ratio >= 0.8
                ? { color: colors.warning, fontWeight: '700' }
                : null,
          ]}
        >
          {percentUsed}% {exceeded ? '· Over budget' : ''}
        </Text>
      </View>
      <View style={styles.progressTrack}>
        <View
          style={[
            styles.progressFill,
            {
              width: `${Math.min(100, percentUsed)}%`,
              backgroundColor: exceeded
                ? colors.danger
                : ratio >= 0.8
                  ? colors.warning
                  : colors.accent,
            },
          ]}
        />
      </View>
      <View style={styles.budgetAmountLine}>
        <MoneyAmount amountPaise={spentPaise} hideAmounts={hideAmounts} style={styles.smallMuted} />
        <Text style={styles.smallMuted}>spent of</Text>
        <MoneyAmount
          amountPaise={amountPaise}
          hideAmounts={hideAmounts}
          style={styles.smallMuted}
        />
        <Text style={styles.smallMuted}>·</Text>
        <MoneyAmount
          amountPaise={remainingPaise}
          hideAmounts={hideAmounts}
          style={styles.smallMuted}
        />
        <Text style={styles.smallMuted}>left</Text>
      </View>
    </View>
  );
}
