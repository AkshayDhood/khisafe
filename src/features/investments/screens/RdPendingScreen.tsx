import { MaterialCommunityIcons } from '@expo/vector-icons';
import { ScrollView, Text, View } from 'react-native';
import SmsPageHeader from '../../sms-import/screens/SmsPageHeader';
import Card from '../../../shared/components/Card/Card';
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
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        {pending.length === 0 ? (
          <Card styles={styles}>
            <View style={featureStyles.emptyState}>
              <View style={featureStyles.emptyIcon}>
                <MaterialCommunityIcons
                  name="check-circle-outline"
                  size={28}
                  color={colors.positive}
                />
              </View>
              <Text style={featureStyles.emptyTitle}>All caught up</Text>
              <Text style={featureStyles.emptyBody}>
                No pending recurring deposit installments right now.
              </Text>
            </View>
          </Card>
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
