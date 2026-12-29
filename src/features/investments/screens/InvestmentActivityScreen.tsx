import { MaterialCommunityIcons } from '@expo/vector-icons';
import { ScrollView, Text, View } from 'react-native';
import SmsPageHeader from '../../sms-import/screens/SmsPageHeader';
import Card from '../../../shared/components/Card/Card';
import type { Palette } from '../../../shared/theme/makeStyles';
import { makeStyles } from '../../../shared/theme/makeStyles';
import type { InvestmentActivity } from '../../../shared/types/domain';
import InvestmentActivityRow from '../components/InvestmentActivityRow';
import { makeInvestmentStyles } from '../utils/investmentStyles';

export default function InvestmentActivityScreen({
  activities,
  hideAmounts,
  colors,
  styles,
  featureStyles,
  onSelect,
}: {
  activities: InvestmentActivity[];
  hideAmounts: boolean;
  colors: Palette;
  styles: ReturnType<typeof makeStyles>;
  featureStyles: ReturnType<typeof makeInvestmentStyles>;
  onSelect: (activity: InvestmentActivity) => void;
}) {
  return (
    <View style={styles.flex}>
      <SmsPageHeader
        title="Recent Activity"
        backLabel="Back to investments"
        styles={styles}
        colors={colors}
      />
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <Card styles={styles}>
          {activities.length === 0 ? (
            <View style={featureStyles.emptyState}>
              <View style={featureStyles.emptyIcon}>
                <MaterialCommunityIcons name="history" size={26} color={colors.accent} />
              </View>
              <Text style={featureStyles.emptyTitle}>No investment activity yet</Text>
              <Text style={featureStyles.emptyBody}>
                Deposits, installments, valuations, and closures will appear here.
              </Text>
            </View>
          ) : (
            activities.map((activity, index) => (
              <InvestmentActivityRow
                key={activity.id}
                activity={activity}
                hideAmounts={hideAmounts}
                colors={colors}
                styles={styles}
                featureStyles={featureStyles}
                onPress={onSelect}
                index={index}
              />
            ))
          )}
        </Card>
      </ScrollView>
    </View>
  );
}
