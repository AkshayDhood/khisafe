import { Text, View } from 'react-native';
import type { Palette } from '../../../styles/makeStyles';
import { makeInvestmentStyles } from './investmentStyles';

export default function InvestmentStatusTag({
  status,
  colors,
  styles,
}: {
  status: 'upcoming' | 'active' | 'matured';
  colors: Palette;
  styles: ReturnType<typeof makeInvestmentStyles>;
}) {
  const label = status === 'upcoming' ? 'Upcoming' : status === 'matured' ? 'Matured' : 'Active';
  return (
    <View
      style={[
        styles.statusTag,
        { backgroundColor: status === 'matured' ? colors.surfaceAlt : colors.accentSoft },
      ]}
    >
      <Text
        style={[
          styles.statusText,
          { color: status === 'matured' ? colors.muted : colors.accent },
        ]}
      >
        {label}
      </Text>
    </View>
  );
}
