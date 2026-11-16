import { ScrollView, Text, View } from 'react-native';
import SmsPageHeader from '../../sms-import/screens/SmsPageHeader';
import type { Palette } from '../../../shared/theme/makeStyles';
import { makeStyles } from '../../../shared/theme/makeStyles';
import type {
  RecurringDeposit,
  RecurringDepositInstalmentInput,
  RecurringDepositPending,
} from '../../../shared/types/domain';
import RdPendingCard from '../components/RdPendingCard';
import { makeInvestmentStyles } from '../utils/investmentStyles';

export default function RdPendingScreen({
  pending,
  deposits,
  hideAmounts,
  colors,
  styles,
  featureStyles,
  onAccept,
  onEdit,
  onSkip,
}: {
  pending: RecurringDepositPending[];
  deposits: RecurringDeposit[];
  hideAmounts: boolean;
  colors: Palette;
  styles: ReturnType<typeof makeStyles>;
  featureStyles: ReturnType<typeof makeInvestmentStyles>;
  onAccept: (id: string) => Promise<void>;
  onEdit: (id: string, input: RecurringDepositInstalmentInput) => Promise<void>;
  onSkip: (id: string) => Promise<void>;
}) {
  return (
    <View style={styles.flex}>
      <SmsPageHeader
        title="Pending installments"
        backLabel="Back to investments"
        styles={styles}
        colors={colors}
      />
      <ScrollView contentContainerStyle={styles.content}>
        {pending.length === 0 ? (
          <Text style={styles.smallMuted}>No pending installments.</Text>
        ) : (
          <RdPendingCard
            pending={pending}
            deposits={deposits}
            hideAmounts={hideAmounts}
            showTitle={false}
            colors={colors}
            styles={styles}
            featureStyles={featureStyles}
            onAccept={onAccept}
            onEdit={onEdit}
            onSkip={onSkip}
          />
        )}
      </ScrollView>
    </View>
  );
}
