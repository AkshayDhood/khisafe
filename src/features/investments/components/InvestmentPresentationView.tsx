import { ScrollView, Text, View } from 'react-native';
import type { ComponentProps } from 'react';
import Card from '../../../shared/components/Card/Card';
import SmsPageHeader from '../../sms-import/screens/SmsPageHeader';
import type { Palette, makeStyles } from '../../../shared/theme/makeStyles';
import type {
  FixedDeposit,
  InvestmentActivity,
  InvestmentModuleType,
  MutualFund,
  MutualFundPendingEntry,
  MutualFundRecurringSchedule,
  MutualFundTransaction,
  MutualFundValuation,
  RecurringDeposit,
  RecurringDepositTransaction,
  RecurringDepositInstalmentInput,
  RecurringDepositPending,
} from '../../../shared/types/domain';
import RdPendingScreen from '../screens/RdPendingScreen';
import InvestmentActivityScreen from '../screens/InvestmentActivityScreen';
import InvestmentsScreen from '../screens/InvestmentsScreen';
import type { makeInvestmentStyles } from '../utils/investmentStyles';

type InvestmentPresentationData = {
  fixedDeposits: FixedDeposit[];
  recurringDeposits: RecurringDeposit[];
  rdTransactions: RecurringDepositTransaction[];
  rdPending: RecurringDepositPending[];
  mutualFunds: MutualFund[];
  mfTransactions: MutualFundTransaction[];
  mfSchedules: MutualFundRecurringSchedule[];
  mfPending: MutualFundPendingEntry[];
  mfValuations: MutualFundValuation[];
  investmentModules: InvestmentModuleType[];
  investmentActivities: InvestmentActivity[];
};

type InvestmentPresentationBaseProps = {
  styles: ReturnType<typeof makeStyles>;
  colors: Palette;
  featureStyles: ReturnType<typeof makeInvestmentStyles>;
  investmentData: InvestmentPresentationData | null | undefined;
  snapshotData: InvestmentPresentationData | null | undefined;
  hideAmounts: boolean;
};

export type InvestmentPresentationViewProps =
  | (InvestmentPresentationBaseProps & {
      mode: 'rd-pending';
      rdRouteId: string | undefined;
      rdActions: {
        onAcceptPending: (id: string) => Promise<void>;
        onEditPending: (id: string, input: RecurringDepositInstalmentInput) => Promise<void>;
        onSkipPending: (id: string) => Promise<void>;
      };
    })
  | (InvestmentPresentationBaseProps & {
      mode: 'activity';
      onSelectActivity: (activity: InvestmentActivity) => void;
    })
  | (InvestmentPresentationBaseProps & {
      mode: 'investments';
      mainKey?: string;
      mainProps: ComponentProps<typeof InvestmentsScreen>;
    });

export function InvestmentPresentationView(props: InvestmentPresentationViewProps) {
  const { styles, colors, featureStyles, investmentData, snapshotData, hideAmounts } = props;

  if (props.mode === 'rd-pending') {
    const activeInvestments = investmentData ?? snapshotData;
    if (!activeInvestments) {
      return (
        <View style={styles.flex}>
          <SmsPageHeader
            title="Pending installments"
            backLabel="Back to investments"
            styles={styles}
            colors={colors}
          />
          <ScrollView contentContainerStyle={styles.content}>
            {[0, 1].map((item) => (
              <Card key={item} styles={styles}>
                <View
                  style={{
                    backgroundColor: colors.surfaceAlt,
                    borderRadius: 6,
                    width: '70%',
                    height: 16,
                  }}
                />
              </Card>
            ))}
          </ScrollView>
        </View>
      );
    }
    return (
      <RdPendingScreen
        pending={
          props.rdRouteId
            ? activeInvestments.rdPending.filter((item) => item.rdId === props.rdRouteId)
            : activeInvestments.rdPending
        }
        deposits={activeInvestments.recurringDeposits}
        hideAmounts={hideAmounts}
        colors={colors}
        styles={styles}
        featureStyles={featureStyles}
        onAccept={props.rdActions.onAcceptPending}
        onEdit={props.rdActions.onEditPending}
        onSkip={props.rdActions.onSkipPending}
      />
    );
  }

  if (props.mode === 'activity') {
    const activeInvestments = investmentData ?? snapshotData;
    if (!activeInvestments) {
      return (
        <View style={styles.flex}>
          <SmsPageHeader
            title="Recent Activity"
            backLabel="Back to investments"
            styles={styles}
            colors={colors}
          />
          <ScrollView contentContainerStyle={styles.content}>
            {[0, 1].map((item) => (
              <Card key={item} styles={styles}>
                <View
                  style={{
                    backgroundColor: colors.surfaceAlt,
                    borderRadius: 6,
                    width: '70%',
                    height: 16,
                  }}
                />
              </Card>
            ))}
          </ScrollView>
        </View>
      );
    }
    return (
      <InvestmentActivityScreen
        activities={activeInvestments.investmentActivities}
        hideAmounts={hideAmounts}
        colors={colors}
        styles={styles}
        featureStyles={featureStyles}
        onSelect={props.onSelectActivity}
      />
    );
  }

  const activeInvestments = investmentData ?? snapshotData;
  if (activeInvestments) {
    return <InvestmentsScreen key={props.mainKey} {...props.mainProps} />;
  }
  return (
    <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
      <View style={styles.header}>
        <View>
          <Text style={styles.eyebrow}>WEALTH & GROWTH</Text>
          <Text style={styles.pageTitle}>Investments</Text>
        </View>
      </View>
      {[0, 1, 2].map((item) => (
        <View key={item} style={styles.card}>
          <View
            style={{
              backgroundColor: colors.surfaceAlt,
              borderRadius: 6,
              width: '75%',
              height: 16,
            }}
          />
          <View
            style={{
              backgroundColor: colors.surfaceAlt,
              borderRadius: 6,
              width: '50%',
              height: 12,
              marginTop: 10,
            }}
          />
        </View>
      ))}
    </ScrollView>
  );
}
