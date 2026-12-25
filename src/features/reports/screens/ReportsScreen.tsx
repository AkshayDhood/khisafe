import { useMemo } from 'react';
import { ScrollView, Text, View } from 'react-native';
import type { Account, Category, DateRange, LedgerTransaction } from '../../../shared/types/domain';
import type { Palette, makeStyles } from '../../../shared/theme/makeStyles';
import {
  categoryExpenseTotals,
  incomeExpenseTotals,
  paymentMethodBreakdown,
} from '../../home/services/accounting';
import {
  addMonths,
  endOfMonth,
  formatDisplayDate,
  parseDateInput,
  parseLocalDate,
  startOfMonth,
} from '../../../shared/utils/dates';
import { methodLabel } from '../../../shared/presentation';
import type { ReportsData } from '../hooks/useReportsData';
import Card from '../../../shared/components/Card/Card';
import ChoiceRow from '../../../app/components/ChoiceRow/ChoiceRow';
import CalendarDateField from '../../../app/components/CalendarDateField/CalendarDateField';
import EmptyState from '../../../shared/components/EmptyState/EmptyState';
import MoneyAmount from '../../../shared/components/MoneyAmount/MoneyAmount';
import ReportRow from '../../../app/components/ReportRow/ReportRow';
import ReportStat from '../../../app/components/ReportStat/ReportStat';
import SectionHeading from '../../../shared/components/SectionHeading/SectionHeading';
import { AccountsCard } from '../../home/screens/HomeScreen';
import HeaderActions from '../../../shared/components/HeaderActions/HeaderActions';

type ReportPeriod = 'day' | 'week' | 'month' | 'year' | 'custom';
type Styles = ReturnType<typeof makeStyles>;

type Props = {
  transactions?: LedgerTransaction[];
  reportData?: ReportsData | null;
  loading?: boolean;
  hideAmounts: boolean;
  styles: Styles;
  colors: Palette;
  reportPeriod: ReportPeriod;
  setReportPeriod: (period: ReportPeriod) => void;
  customStart: string;
  setCustomStart: (value: string) => void;
  customEnd: string;
  setCustomEnd: (value: string) => void;
  currentDate: string;
  range: DateRange;
  categoryMap: ReadonlyMap<string, Category>;
  lentAndBorrowed?: { lentPaise: number; borrowedPaise: number };
  dues?: number;
  accountBalances?: { account: Account; balance: number }[];
  onOpenAccount?: (accountId: string) => void;
  onOpenVault?: () => void;
  onOpenSettings?: () => void;
};

export default function ReportsScreen({
  transactions = [],
  reportData,
  loading = false,
  hideAmounts,
  styles,
  colors,
  reportPeriod,
  setReportPeriod,
  customStart,
  setCustomStart,
  customEnd,
  setCustomEnd,
  currentDate,
  range,
  categoryMap,
  lentAndBorrowed = { lentPaise: 0, borrowedPaise: 0 },
  dues = 0,
  accountBalances = [],
  onOpenAccount,
  onOpenVault,
  onOpenSettings,
}: Props) {
  const reportTotals = useMemo(
    () => (reportData ? reportData.reportTotals : incomeExpenseTotals(transactions, range)),
    [reportData, transactions, range],
  );
  const categories = useMemo(
    () =>
      reportData
        ? reportData.categories.filter(([, amount]) => amount !== 0)
        : [...categoryExpenseTotals(transactions, range).entries()]
            .filter(([, amount]) => amount !== 0)
            .sort((left, right) => right[1] - left[1]),
    [reportData, transactions, range],
  );
  const methods = useMemo(
    () =>
      reportData
        ? reportData.methods
        : [...paymentMethodBreakdown(transactions, range).entries()].sort(
            (left, right) => right[1] - left[1],
          ),
    [reportData, transactions, range],
  );
  const periodLabels: Record<ReportPeriod, string> = {
    day: 'Today',
    week: 'This week',
    month: 'This month',
    year: 'This year',
    custom: 'Custom period',
  };
  const customValid = useMemo(() => {
    try {
      const start = parseDateInput(customStart);
      const end = parseDateInput(customEnd);
      return start <= end && start <= currentDate && end <= currentDate;
    } catch {
      return false;
    }
  }, [customStart, customEnd, currentDate]);
  const trend = useMemo(
    () =>
      reportData
        ? reportData.trend
        : Array.from({ length: 6 }, (_, index) => {
            const monthStart = addMonths(startOfMonth(currentDate), index - 5);
            const monthEnd = endOfMonth(monthStart);
            const monthTotal = incomeExpenseTotals(transactions, {
              start: monthStart,
              end: monthEnd,
            }).expensePaise;
            return {
              label: new Intl.DateTimeFormat('en-IN', { month: 'short' }).format(
                parseLocalDate(monthStart),
              ),
              amount: monthTotal,
            };
          }),
    [reportData, transactions, currentDate],
  );
  const trendMaximum = useMemo(() => Math.max(1, ...trend.map((item) => item.amount)), [trend]);
  const effectiveLentAndBorrowed = reportData?.lentAndBorrowed ?? lentAndBorrowed;
  const effectiveDues = reportData?.dues ?? dues;

  return (
    <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
      <View style={styles.header}>
        <View>
          <Text style={styles.eyebrow}>INSIGHTS</Text>
          <Text style={styles.pageTitle}>Reports</Text>
        </View>
        {onOpenVault && onOpenSettings ? (
          <HeaderActions
            styles={styles}
            colors={colors}
            onOpenVault={onOpenVault}
            onOpenSettings={onOpenSettings}
          />
        ) : null}
      </View>
      <ChoiceRow
        choices={['day', 'week', 'month', 'year', 'custom'].map((value) => ({
          label: value[0].toUpperCase() + value.slice(1),
          value,
        }))}
        selected={reportPeriod}
        onSelect={(value) => setReportPeriod(value as ReportPeriod)}
        styles={styles}
      />
      {loading && !reportData ? (
        <>
          {[0, 1, 2].map((item) => (
            <Card key={item} styles={styles}>
              <View
                style={{
                  backgroundColor: colors.surfaceAlt,
                  borderRadius: 6,
                  width: '70%',
                  height: 16,
                }}
              />
              <View
                style={{
                  backgroundColor: colors.surfaceAlt,
                  borderRadius: 6,
                  width: '45%',
                  height: 12,
                  marginTop: 10,
                }}
              />
            </Card>
          ))}
        </>
      ) : (
        <>
          {reportPeriod === 'custom' && (
            <View style={styles.customDates}>
              <CalendarDateField
                value={customStart}
                onChange={setCustomStart}
                label="Start date"
                allowClear={false}
                colors={colors}
                styles={styles}
              />
              <CalendarDateField
                value={customEnd}
                onChange={setCustomEnd}
                label="End date"
                allowClear={false}
                colors={colors}
                styles={styles}
              />
              {!customValid && (
                <Text style={styles.errorText}>Enter a valid date range using DD MMM YYYY.</Text>
              )}
            </View>
          )}
          <Card styles={styles}>
            <Text style={styles.cardKicker}>
              {periodLabels[reportPeriod]} · {formatDisplayDate(range.start)} –{' '}
              {formatDisplayDate(range.end)}
            </Text>
            <View style={styles.reportStats}>
              <ReportStat
                label="Income"
                amountPaise={reportTotals.incomePaise}
                hideAmounts={hideAmounts}
                color={colors.positive}
                styles={styles}
              />
              <ReportStat
                label="Expenses"
                amountPaise={reportTotals.expensePaise}
                hideAmounts={hideAmounts}
                color={colors.danger}
                styles={styles}
              />
              <ReportStat
                label="Net cash flow"
                amountPaise={reportTotals.netPaise}
                hideAmounts={hideAmounts}
                color={reportTotals.netPaise < 0 ? colors.danger : colors.positive}
                styles={styles}
              />
            </View>
          </Card>
          <Card styles={styles}>
            <SectionHeading title="Category breakdown" divider styles={styles} />
            {categories.length === 0 ? (
              <EmptyState
                title="No activity in this period"
                body="Your category report will show up when you add transactions."
              />
            ) : (
              categories.map(([id, amount], index) => (
                <View
                  key={id}
                  style={[styles.reportRow, index === 0 ? { borderTopWidth: 0 } : null]}
                >
                  <View style={styles.transactionDescription}>
                    <Text style={styles.rowTitle}>{categoryMap.get(id)?.name ?? 'Other'}</Text>
                    <Text style={styles.smallMuted}>
                      {amount < 0 ? 'Net refunds' : 'Expenses after refunds'}
                    </Text>
                  </View>
                  <MoneyAmount
                    amountPaise={amount}
                    hideAmounts={hideAmounts}
                    style={styles.amount}
                  />
                </View>
              ))
            )}
          </Card>
          <Card styles={styles}>
            <SectionHeading title="Six-month spending trend" divider styles={styles} />
            {trend.map((item, index) => {
              const ratio =
                trendMaximum > 0 ? Math.min(1, Math.max(0, item.amount) / trendMaximum) : 0;
              return (
                <View key={`${item.label}-${index}`} style={styles.trendRow}>
                  <Text style={styles.trendMonthLabel}>{item.label}</Text>
                  <View style={styles.trendBarTrack}>
                    <View style={[styles.trendBar, { width: `${ratio * 100}%` }]} />
                  </View>
                  <MoneyAmount
                    amountPaise={item.amount}
                    hideAmounts={hideAmounts}
                    compact
                    style={styles.trendAmount}
                  />
                </View>
              );
            })}
          </Card>
          <Card styles={styles}>
            <SectionHeading title="Payment methods" divider styles={styles} />
            {methods.length === 0 ? (
              <EmptyState
                title="No payments to report"
                body="Payment breakdowns are based on recorded expenses."
              />
            ) : (
              methods.map(([method, amount], index) => (
                <View
                  key={method}
                  style={[styles.reportRow, index === 0 ? { borderTopWidth: 0 } : null]}
                >
                  <Text style={styles.rowTitle}>{methodLabel(method)}</Text>
                  <MoneyAmount
                    amountPaise={amount}
                    hideAmounts={hideAmounts}
                    style={styles.amount}
                  />
                </View>
              ))
            )}
          </Card>
          <AccountsCard
            accountBalances={accountBalances}
            hideAmounts={hideAmounts}
            styles={styles}
            colors={colors}
            onOpenAccount={onOpenAccount}
          />
          <Card styles={styles}>
            <SectionHeading title="Loans and cards" divider styles={styles} />
            <View style={[styles.reportRow, { borderTopWidth: 0 }]}>
              <Text style={styles.rowTitle}>Outstanding lent</Text>
              <MoneyAmount
                amountPaise={effectiveLentAndBorrowed.lentPaise}
                hideAmounts={hideAmounts}
                style={styles.amount}
              />
            </View>
            <ReportRow
              label="Outstanding borrowed"
              amountPaise={effectiveLentAndBorrowed.borrowedPaise}
              hideAmounts={hideAmounts}
              styles={styles}
            />
            <ReportRow
              label="Credit card dues"
              amountPaise={effectiveDues}
              hideAmounts={hideAmounts}
              styles={styles}
            />
          </Card>
        </>
      )}
    </ScrollView>
  );
}
