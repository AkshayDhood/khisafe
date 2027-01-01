import { useMemo } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import type { Account, Category, DateRange, LedgerTransaction } from '../../../shared/types/domain';
import type { Palette, makeStyles } from '../../../shared/theme/makeStyles';
import {
  budgetProgressFromSpent,
  categoryExpenseTotals,
  incomeExpenseTotals,
  paymentMethodBreakdown,
} from '../../home/services/accounting';
import {
  formatAccountSubtitle,
  groupActiveAccountsForHome,
} from '../../home/services/accountOverview';
import { shouldShowOverallBudget } from '../../budgets/helpers/budgetPresentation';
import { formatDisplayDate, parseLocalDate } from '../../../shared/utils/dates';
import { methodLabel } from '../../../shared/presentation';
import type { ReportsData } from '../hooks/useReportsData';
import Card from '../../../shared/components/Card/Card';
import ChoiceRow from '../../../app/components/ChoiceRow/ChoiceRow';
import CalendarDateField from '../../../app/components/CalendarDateField/CalendarDateField';
import EmptyState from '../../../shared/components/EmptyState/EmptyState';
import MoneyAmount from '../../../shared/components/MoneyAmount/MoneyAmount';
import SectionHeading from '../../../shared/components/SectionHeading/SectionHeading';
import HeaderActions from '../../../shared/components/HeaderActions/HeaderActions';
import StickyScreenHeader from '../../../shared/components/StickyScreenHeader/StickyScreenHeader';
import IncomeExpenseBarChart from '../../../shared/components/Charts/IncomeExpenseBarChart';
import SpendingTrendChart from '../../../shared/components/Charts/SpendingTrendChart';
import CategoryBreakdownChart from '../../../shared/components/Charts/CategoryDonutChart';
import ProgressBar from '../../../shared/components/Charts/ProgressBar';
import {
  buildReportMonthlySeries,
  calculateAverageMonthlySavings,
  calculateSavingsRate,
  computeDeltaPercent,
  isValidReportCustomRange,
} from '../utils/reportPresentation';

export type ReportPeriod =
  'day' | 'week' | 'month' | 'last_month' | 'last_3_months' | 'last_6_months' | 'year' | 'custom';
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
  onOpenCategoryTransactions?: (
    categoryId: string,
    range: DateRange,
    kind: 'expense' | 'income',
  ) => void;
  onOpenVault?: () => void;
  onOpenSettings?: () => void;
};

const PERIOD_CHOICES: { value: ReportPeriod; label: string }[] = [
  { value: 'month', label: 'This month' },
  { value: 'last_month', label: 'Last month' },
  { value: 'last_3_months', label: '3M' },
  { value: 'last_6_months', label: '6M' },
  { value: 'year', label: 'This year' },
  { value: 'custom', label: 'Custom' },
];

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
  accountBalances = [],
  onOpenAccount,
  onOpenCategoryTransactions,
  onOpenVault,
  onOpenSettings,
}: Props) {
  const reportTotals = useMemo(
    () => (reportData ? reportData.reportTotals : incomeExpenseTotals(transactions, range)),
    [reportData, transactions, range],
  );
  const previousTotals = reportData?.previousTotals ?? null;

  const categories = useMemo(
    () =>
      reportData
        ? reportData.categories.filter(([, amount]) => amount !== 0)
        : [...categoryExpenseTotals(transactions, range).entries()]
            .filter(([, amount]) => amount !== 0)
            .sort((left, right) => right[1] - left[1]),
    [reportData, transactions, range],
  );

  const categoryChartItems = useMemo(
    () =>
      categories.map(([id, amount]) => {
        const cat = categoryMap.get(id);
        return {
          id,
          name: cat?.name ?? 'Other',
          amountPaise: amount,
          color: cat?.color ?? colors.accent,
        };
      }),
    [categories, categoryMap, colors.accent],
  );

  const incomeCategories = useMemo(
    () => reportData?.incomeCategories ?? [],
    [reportData?.incomeCategories],
  );

  const incomeCategoryChartItems = useMemo(
    () =>
      incomeCategories.map(([id, amount]) => {
        const cat = categoryMap.get(id);
        return {
          id,
          name: cat?.name ?? 'Other',
          amountPaise: amount,
          color: cat?.color ?? colors.positive,
        };
      }),
    [incomeCategories, categoryMap, colors.positive],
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
  const totalMethodSpend = useMemo(
    () => methods.reduce((sum, [, amount]) => sum + Math.max(0, amount), 0),
    [methods],
  );

  const periodLabels: Record<ReportPeriod, string> = {
    day: 'Today',
    week: 'This week',
    month: 'This month',
    last_month: 'Last month',
    last_3_months: 'Last 3 months',
    last_6_months: 'Last 6 months',
    year: 'This year',
    custom: 'Custom period',
  };

  const customValid = useMemo(
    () => isValidReportCustomRange(customStart, customEnd, currentDate),
    [customStart, customEnd, currentDate],
  );

  const monthlySeries = useMemo(
    () => buildReportMonthlySeries(reportData, transactions, currentDate),
    [reportData, transactions, currentDate],
  );

  const trend = useMemo(
    () =>
      reportData
        ? reportData.trend
        : monthlySeries.map((item) => ({
            label: item.label,
            amount: item.expensePaise,
          })),
    [reportData, monthlySeries],
  );

  const averageMonthlySavings = useMemo(
    () => calculateAverageMonthlySavings(monthlySeries),
    [monthlySeries],
  );

  const savingsRate = useMemo(
    () => calculateSavingsRate(reportTotals.incomePaise, reportTotals.expensePaise),
    [reportTotals.incomePaise, reportTotals.expensePaise],
  );

  const incomeDelta = useMemo(
    () =>
      previousTotals
        ? computeDeltaPercent(reportTotals.incomePaise, previousTotals.incomePaise)
        : null,
    [previousTotals, reportTotals.incomePaise],
  );
  const expenseDelta = useMemo(
    () =>
      previousTotals
        ? computeDeltaPercent(reportTotals.expensePaise, previousTotals.expensePaise)
        : null,
    [previousTotals, reportTotals.expensePaise],
  );

  // Reuse existing account grouping helper; never clamp negative Cash or Bank balances to zero.
  const { cashAccounts, bankAccounts, creditCardAccounts } = useMemo(
    () => groupActiveAccountsForHome(accountBalances),
    [accountBalances],
  );
  const totalCashBalance = useMemo(
    () => cashAccounts.reduce((sum, item) => sum + item.balance, 0),
    [cashAccounts],
  );
  const totalBankBalance = useMemo(
    () => bankAccounts.reduce((sum, item) => sum + item.balance, 0),
    [bankAccounts],
  );
  // Total Available Balance strictly equals Cash Available Balance + Bank Accounts Available Balance.
  // Credit card dues, credit limits, loans, and deficits are intentionally excluded.
  const totalAvailableBalance = totalCashBalance + totalBankBalance;
  const totalCreditCardOutstanding = useMemo(
    () => creditCardAccounts.reduce((sum, item) => sum + item.outstandingDue, 0),
    [creditCardAccounts],
  );

  const activeRecurring = useMemo(
    () =>
      (reportData?.recurring ?? [])
        .filter((item) => item.isActive)
        .sort((a, b) => a.nextDueDate.localeCompare(b.nextDueDate)),
    [reportData?.recurring],
  );

  const budgets = reportData?.budgets ?? [];
  const overallBudgetPaise = reportData?.overallMonthlyBudgetPaise ?? null;
  const categoryTotalsForBudgetMonth = reportData?.categoryTotalsForBudgetMonth;
  const budgetMonthExpense = reportData?.budgetMonthExpensePaise ?? 0;
  const budgetMonthLabel = reportData?.budgetMonth
    ? new Intl.DateTimeFormat('en-IN', { month: 'short', year: 'numeric' }).format(
        parseLocalDate(`${reportData.budgetMonth}-01`),
      )
    : 'Selected month';
  const comparisonLabel = reportData?.comparisonLabel ?? 'vs prior';
  const hasAnyBudget = shouldShowOverallBudget(overallBudgetPaise) || budgets.length > 0;
  const isInvalidCustom = reportPeriod === 'custom' && !customValid;

  return (
    <View style={styles.screen}>
      <StickyScreenHeader>
        <View style={styles.header}>
          <View>
            <Text style={styles.eyebrow}>FINANCIAL ANALYTICS</Text>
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
      </StickyScreenHeader>
      <ScrollView
        contentContainerStyle={[styles.content, { paddingTop: 4 }]}
        showsVerticalScrollIndicator={false}
      >
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          <ChoiceRow
            choices={PERIOD_CHOICES}
            selected={reportPeriod}
            onSelect={(value) => {
              setReportPeriod(value as ReportPeriod);
            }}
            styles={styles}
          />
        </ScrollView>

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

            {isInvalidCustom ? (
              <Card styles={styles}>
                <EmptyState
                  title="Invalid custom date range"
                  body="Choose a start date on or before the end date, with both dates on or before today, to view analytics for this period."
                />
              </Card>
            ) : (
              <>
                {/* Cash Flow Summary, Savings Rate & Period Comparison */}
                <Card styles={styles}>
                  <View style={styles.rowBetween}>
                    <Text style={styles.cardKicker}>
                      {periodLabels[reportPeriod]} · {formatDisplayDate(range.start)} –{' '}
                      {formatDisplayDate(range.end)}
                    </Text>
                  </View>

                  <View style={{ marginTop: 14, gap: 12 }}>
                    <View style={{ flexDirection: 'row', gap: 10 }}>
                      <View
                        style={{
                          flex: 1,
                          backgroundColor: colors.positiveSoft,
                          borderRadius: 14,
                          padding: 12,
                          gap: 4,
                        }}
                      >
                        <Text style={{ fontSize: 11, fontWeight: '700', color: colors.positive }}>
                          Income
                        </Text>
                        <MoneyAmount
                          amountPaise={reportTotals.incomePaise}
                          hideAmounts={hideAmounts}
                          align="start"
                          compact
                          style={{ fontSize: 17, fontWeight: '800', color: colors.text }}
                        />
                        {incomeDelta !== null ? (
                          <Text style={{ fontSize: 10, fontWeight: '700', color: colors.muted }}>
                            {incomeDelta >= 0 ? '+' : ''}
                            {incomeDelta}% {comparisonLabel}
                          </Text>
                        ) : (
                          <Text style={{ fontSize: 10, color: colors.muted }}>No prior data</Text>
                        )}
                      </View>

                      <View
                        style={{
                          flex: 1,
                          backgroundColor: colors.dangerSoft,
                          borderRadius: 14,
                          padding: 12,
                          gap: 4,
                        }}
                      >
                        <Text style={{ fontSize: 11, fontWeight: '700', color: colors.danger }}>
                          Expenses
                        </Text>
                        <MoneyAmount
                          amountPaise={reportTotals.expensePaise}
                          hideAmounts={hideAmounts}
                          align="start"
                          compact
                          style={{ fontSize: 17, fontWeight: '800', color: colors.text }}
                        />
                        {expenseDelta !== null ? (
                          <Text style={{ fontSize: 10, fontWeight: '700', color: colors.muted }}>
                            {expenseDelta >= 0 ? '+' : ''}
                            {expenseDelta}% {comparisonLabel}
                          </Text>
                        ) : (
                          <Text style={{ fontSize: 10, color: colors.muted }}>No prior data</Text>
                        )}
                      </View>
                    </View>

                    <View
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        paddingTop: 10,
                        borderTopWidth: StyleSheet.hairlineWidth,
                        borderTopColor: colors.border,
                      }}
                    >
                      <View>
                        <Text style={styles.smallMuted}>Net cash flow</Text>
                        <MoneyAmount
                          amountPaise={reportTotals.netPaise}
                          hideAmounts={hideAmounts}
                          align="start"
                          style={{
                            fontSize: 18,
                            fontWeight: '800',
                            color: reportTotals.netPaise < 0 ? colors.danger : colors.positive,
                            marginTop: 2,
                          }}
                        />
                      </View>
                      <View style={{ alignItems: 'flex-end' }}>
                        <Text style={styles.smallMuted}>Savings rate</Text>
                        <Text
                          style={{
                            fontSize: 18,
                            fontWeight: '800',
                            color:
                              savingsRate === null
                                ? colors.muted
                                : savingsRate < 0
                                  ? colors.danger
                                  : colors.positive,
                            marginTop: 2,
                          }}
                        >
                          {savingsRate === null ? '—' : `${savingsRate}%`}
                        </Text>
                        {savingsRate === null ? (
                          <Text style={{ fontSize: 10, color: colors.muted }}>Needs income</Text>
                        ) : null}
                      </View>
                    </View>
                  </View>
                </Card>

                {/* Income vs Expenses Monthly Bar Chart */}
                <Card styles={styles}>
                  <SectionHeading title="Income vs expenses" divider styles={styles} />
                  <IncomeExpenseBarChart
                    data={monthlySeries}
                    hideAmounts={hideAmounts}
                    colors={colors}
                  />
                  {averageMonthlySavings !== null ? (
                    <View
                      style={[
                        styles.rowBetween,
                        {
                          marginTop: 12,
                          paddingTop: 10,
                          borderTopWidth: StyleSheet.hairlineWidth,
                          borderTopColor: colors.border,
                        },
                      ]}
                    >
                      <Text style={styles.smallMuted}>Avg. monthly net savings (6M)</Text>
                      <MoneyAmount
                        amountPaise={averageMonthlySavings}
                        hideAmounts={hideAmounts}
                        compact
                        style={[
                          styles.amount,
                          {
                            color: averageMonthlySavings < 0 ? colors.danger : colors.positive,
                          },
                        ]}
                      />
                    </View>
                  ) : null}
                </Card>

                {/* Six-month Spending Trend Line Chart */}
                <Card styles={styles}>
                  <SectionHeading title="Spending trend" divider styles={styles} />
                  <SpendingTrendChart data={trend} hideAmounts={hideAmounts} colors={colors} />
                </Card>

                {/* Combined Accounts Card (Cash + Bank Accounts only, with Available Balance below divider) */}
                <Card styles={styles}>
                  <SectionHeading title="Accounts" divider styles={styles} />
                  {cashAccounts.length === 0 && bankAccounts.length === 0 ? (
                    <EmptyState
                      title="No cash or bank accounts"
                      body="Cash and bank accounts you add will appear here."
                    />
                  ) : (
                    <>
                      {cashAccounts.map(({ account, balance }, index) => (
                        <Pressable
                          key={account.id}
                          accessibilityRole="button"
                          accessibilityLabel={`${account.name}, ${formatAccountSubtitle(account)}`}
                          onPress={() => onOpenAccount?.(account.id)}
                          style={({ pressed }) => [
                            styles.reportRow,
                            index === 0 ? { borderTopWidth: 0 } : null,
                            pressed && { opacity: 0.72 },
                          ]}
                        >
                          <View
                            style={{
                              flexDirection: 'row',
                              alignItems: 'center',
                              gap: 10,
                              flex: 1,
                              minWidth: 0,
                            }}
                          >
                            <View
                              style={[styles.categoryDot, { backgroundColor: colors.positiveSoft }]}
                            >
                              <MaterialCommunityIcons
                                name="wallet-outline"
                                size={18}
                                color={colors.positive}
                              />
                            </View>
                            <View style={styles.transactionDescription}>
                              <Text numberOfLines={1} style={styles.rowTitle}>
                                {account.name}
                              </Text>
                              <Text numberOfLines={1} style={styles.smallMuted}>
                                {formatAccountSubtitle(account)}
                              </Text>
                            </View>
                          </View>
                          <MoneyAmount
                            amountPaise={balance}
                            hideAmounts={hideAmounts}
                            style={[styles.amount, balance < 0 ? { color: colors.danger } : null]}
                          />
                        </Pressable>
                      ))}
                      {bankAccounts.map(({ account, balance }, index) => (
                        <Pressable
                          key={account.id}
                          accessibilityRole="button"
                          accessibilityLabel={`${account.name}, ${formatAccountSubtitle(account)}`}
                          onPress={() => onOpenAccount?.(account.id)}
                          style={({ pressed }) => [
                            styles.reportRow,
                            cashAccounts.length === 0 && index === 0 ? { borderTopWidth: 0 } : null,
                            pressed && { opacity: 0.72 },
                          ]}
                        >
                          <View
                            style={{
                              flexDirection: 'row',
                              alignItems: 'center',
                              gap: 10,
                              flex: 1,
                              minWidth: 0,
                            }}
                          >
                            <View
                              style={[styles.categoryDot, { backgroundColor: colors.accentSoft }]}
                            >
                              <MaterialCommunityIcons
                                name="bank-outline"
                                size={18}
                                color={colors.accent}
                              />
                            </View>
                            <View style={styles.transactionDescription}>
                              <Text numberOfLines={1} style={styles.rowTitle}>
                                {account.name}
                              </Text>
                              <Text numberOfLines={1} style={styles.smallMuted}>
                                {formatAccountSubtitle(account)}
                              </Text>
                            </View>
                          </View>
                          <MoneyAmount
                            amountPaise={balance}
                            hideAmounts={hideAmounts}
                            style={[styles.amount, balance < 0 ? { color: colors.danger } : null]}
                          />
                        </Pressable>
                      ))}
                    </>
                  )}

                  <View
                    style={[
                      styles.rowBetween,
                      {
                        marginTop: 6,
                        paddingTop: 12,
                        borderTopWidth: StyleSheet.hairlineWidth,
                        borderTopColor: colors.border,
                      },
                    ]}
                  >
                    <Text
                      style={{
                        fontSize: 14,
                        fontWeight: '800',
                        color: colors.text,
                      }}
                    >
                      Available Balance
                    </Text>
                    <MoneyAmount
                      amountPaise={totalAvailableBalance}
                      hideAmounts={hideAmounts}
                      style={[
                        styles.amount,
                        {
                          fontSize: 16,
                          fontWeight: '800',
                          color: totalAvailableBalance < 0 ? colors.danger : colors.text,
                        },
                      ]}
                    />
                  </View>
                </Card>

                {/* Separate Credit Cards Card (Independent of Accounts & Available Balance) */}
                <Card styles={styles}>
                  <View
                    style={[
                      styles.rowBetween,
                      { marginBottom: creditCardAccounts.length > 0 ? 6 : 0 },
                    ]}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                      <View style={[styles.categoryDot, { backgroundColor: colors.dangerSoft }]}>
                        <MaterialCommunityIcons
                          name="credit-card-outline"
                          size={19}
                          color={colors.danger}
                        />
                      </View>
                      <View>
                        <Text style={styles.sectionTitle}>Credit cards</Text>
                        <Text style={styles.smallMuted}>
                          {creditCardAccounts.length}{' '}
                          {creditCardAccounts.length === 1 ? 'active card' : 'active cards'}
                        </Text>
                      </View>
                    </View>
                    <View style={{ alignItems: 'flex-end' }}>
                      <MoneyAmount
                        amountPaise={totalCreditCardOutstanding}
                        hideAmounts={hideAmounts}
                        style={[
                          styles.amount,
                          {
                            fontSize: 16,
                            fontWeight: '800',
                            color: totalCreditCardOutstanding > 0 ? colors.danger : colors.text,
                          },
                        ]}
                      />
                      <Text style={styles.smallMuted}>Outstanding dues</Text>
                    </View>
                  </View>
                  {creditCardAccounts.length === 0 ? (
                    <EmptyState
                      title="No credit cards"
                      body="Credit cards you add will appear separately here."
                    />
                  ) : (
                    creditCardAccounts.map(({ account, outstandingDue }) => {
                      const hasLimit = (account.creditLimitPaise ?? 0) > 0;
                      const limit = account.creditLimitPaise ?? 0;
                      const ratio = hasLimit ? outstandingDue / limit : 0;
                      const available = hasLimit ? Math.max(0, limit - outstandingDue) : null;
                      return (
                        <Pressable
                          key={account.id}
                          accessibilityRole="button"
                          accessibilityLabel={`${account.name}, ${formatAccountSubtitle(account)}`}
                          onPress={() => onOpenAccount?.(account.id)}
                          style={({ pressed }) => [
                            {
                              borderTopWidth: StyleSheet.hairlineWidth,
                              borderTopColor: colors.border,
                              paddingVertical: 11,
                              gap: hasLimit ? 6 : 0,
                            },
                            pressed && { opacity: 0.72 },
                          ]}
                        >
                          <View style={styles.rowBetween}>
                            <View style={styles.transactionDescription}>
                              <Text numberOfLines={1} style={styles.rowTitle}>
                                {account.name}
                              </Text>
                              <Text numberOfLines={1} style={styles.smallMuted}>
                                {formatAccountSubtitle(account)}
                              </Text>
                            </View>
                            <View style={{ alignItems: 'flex-end' }}>
                              <MoneyAmount
                                amountPaise={outstandingDue}
                                hideAmounts={hideAmounts}
                                style={styles.amount}
                              />
                              <Text style={styles.smallMuted}>
                                {hasLimit ? `${Math.round(ratio * 100)}% used` : 'Due'}
                              </Text>
                            </View>
                          </View>
                          {hasLimit && available !== null ? (
                            <View style={{ gap: 4 }}>
                              <ProgressBar
                                ratio={ratio}
                                trackColor={colors.surfaceAlt}
                                fillColor={
                                  ratio >= 0.8
                                    ? colors.danger
                                    : ratio >= 0.5
                                      ? colors.warning
                                      : colors.accent
                                }
                                height={5}
                              />
                              <View style={styles.rowBetween}>
                                <Text style={styles.smallMuted}>Credit limit</Text>
                                <MoneyAmount
                                  amountPaise={limit}
                                  hideAmounts={hideAmounts}
                                  style={styles.smallMuted}
                                />
                              </View>
                              <View style={styles.rowBetween}>
                                <Text style={styles.smallMuted}>Available credit</Text>
                                <MoneyAmount
                                  amountPaise={available}
                                  hideAmounts={hideAmounts}
                                  style={styles.smallMuted}
                                />
                              </View>
                            </View>
                          ) : null}
                        </Pressable>
                      );
                    })
                  )}
                </Card>

                {/* Expense Categories with Direct Drill-down */}
                <Card styles={styles}>
                  <SectionHeading title="Expense categories" divider styles={styles} />
                  {categories.length === 0 ? (
                    <EmptyState
                      title="No activity in this period"
                      body="Your category report will show up when you add transactions."
                    />
                  ) : (
                    <CategoryBreakdownChart
                      items={categoryChartItems}
                      selectedCategoryId={null}
                      onSelectCategory={() => undefined}
                      onDrillDown={
                        onOpenCategoryTransactions
                          ? (categoryId) => onOpenCategoryTransactions(categoryId, range, 'expense')
                          : undefined
                      }
                      hideAmounts={hideAmounts}
                      colors={colors}
                      kindLabel="expenses"
                    />
                  )}
                </Card>

                {/* Income Categories with Direct Drill-down */}
                {incomeCategoryChartItems.length > 0 ? (
                  <Card styles={styles}>
                    <SectionHeading title="Income categories" divider styles={styles} />
                    <CategoryBreakdownChart
                      items={incomeCategoryChartItems}
                      selectedCategoryId={null}
                      onSelectCategory={() => undefined}
                      onDrillDown={
                        onOpenCategoryTransactions
                          ? (categoryId) => onOpenCategoryTransactions(categoryId, range, 'income')
                          : undefined
                      }
                      hideAmounts={hideAmounts}
                      colors={colors}
                      kindLabel="income"
                    />
                  </Card>
                ) : null}

                {/* Budget Utilization (Scoped to Selected Reporting Month) */}
                {hasAnyBudget ? (
                  <Card styles={styles}>
                    <SectionHeading title="Budget utilization" divider styles={styles} />
                    <Text style={[styles.smallMuted, { marginBottom: 4 }]}>
                      {budgetMonthLabel} budget progress
                    </Text>
                    {shouldShowOverallBudget(overallBudgetPaise)
                      ? (() => {
                          const limit = overallBudgetPaise!;
                          const ratio = limit > 0 ? Math.max(0, budgetMonthExpense) / limit : 0;
                          const pct = Math.round(ratio * 100);
                          const exceeded = budgetMonthExpense > limit;
                          const remaining = limit - budgetMonthExpense;
                          return (
                            <View style={styles.budgetRow}>
                              <View style={styles.rowBetween}>
                                <Text style={styles.rowTitle}>Overall monthly budget</Text>
                                <Text
                                  style={[
                                    styles.smallMuted,
                                    { fontWeight: '700' },
                                    exceeded ? { color: colors.danger } : null,
                                  ]}
                                >
                                  {pct}%{exceeded ? ' · Over budget' : ''}
                                </Text>
                              </View>
                              <ProgressBar
                                ratio={ratio}
                                trackColor={colors.surfaceAlt}
                                fillColor={
                                  exceeded
                                    ? colors.danger
                                    : ratio >= 0.8
                                      ? colors.warning
                                      : colors.accent
                                }
                                height={7}
                              />
                              <View style={styles.budgetAmountLine}>
                                <MoneyAmount
                                  amountPaise={Math.max(0, budgetMonthExpense)}
                                  hideAmounts={hideAmounts}
                                  style={styles.smallMuted}
                                />
                                <Text style={styles.smallMuted}>of</Text>
                                <MoneyAmount
                                  amountPaise={limit}
                                  hideAmounts={hideAmounts}
                                  style={styles.smallMuted}
                                />
                                <Text style={styles.smallMuted}>·</Text>
                                <MoneyAmount
                                  amountPaise={remaining}
                                  hideAmounts={hideAmounts}
                                  style={[
                                    styles.smallMuted,
                                    exceeded ? { color: colors.danger, fontWeight: '700' } : null,
                                  ]}
                                />
                                <Text style={styles.smallMuted}>{exceeded ? 'over' : 'left'}</Text>
                              </View>
                            </View>
                          );
                        })()
                      : null}

                    {budgets.map((budget) => {
                      const spentPaise = categoryTotalsForBudgetMonth?.get(budget.categoryId) ?? 0;
                      const progress = budgetProgressFromSpent(budget, spentPaise);
                      const catName = categoryMap.get(budget.categoryId)?.name ?? 'Category';
                      const ratio = progress.percentUsed / 100;
                      return (
                        <View key={budget.id} style={styles.budgetRow}>
                          <View style={styles.rowBetween}>
                            <Text style={styles.rowTitle}>{catName}</Text>
                            <Text
                              style={[
                                styles.smallMuted,
                                { fontWeight: '700' },
                                progress.exceeded ? { color: colors.danger } : null,
                              ]}
                            >
                              {progress.percentUsed}%{progress.exceeded ? ' · Over' : ''}
                            </Text>
                          </View>
                          <ProgressBar
                            ratio={ratio}
                            trackColor={colors.surfaceAlt}
                            fillColor={
                              progress.exceeded
                                ? colors.danger
                                : ratio >= 0.8
                                  ? colors.warning
                                  : colors.accent
                            }
                            height={6}
                          />
                          <View style={styles.budgetAmountLine}>
                            <MoneyAmount
                              amountPaise={progress.spentPaise}
                              hideAmounts={hideAmounts}
                              style={styles.smallMuted}
                            />
                            <Text style={styles.smallMuted}>of</Text>
                            <MoneyAmount
                              amountPaise={budget.amountPaise}
                              hideAmounts={hideAmounts}
                              style={styles.smallMuted}
                            />
                            <Text style={styles.smallMuted}>·</Text>
                            <MoneyAmount
                              amountPaise={progress.remainingPaise}
                              hideAmounts={hideAmounts}
                              style={[
                                styles.smallMuted,
                                progress.exceeded
                                  ? { color: colors.danger, fontWeight: '700' }
                                  : null,
                              ]}
                            />
                            <Text style={styles.smallMuted}>
                              {progress.exceeded ? 'over' : 'left'}
                            </Text>
                          </View>
                        </View>
                      );
                    })}
                  </Card>
                ) : null}

                {/* Payment Methods */}
                <Card styles={styles}>
                  <SectionHeading title="Payment methods" divider styles={styles} />
                  {methods.length === 0 ? (
                    <EmptyState
                      title="No payments to report"
                      body="Payment breakdowns are based on recorded expenses."
                    />
                  ) : (
                    methods.map(([method, amount], index) => {
                      const share =
                        totalMethodSpend > 0 ? Math.max(0, amount) / totalMethodSpend : 0;
                      return (
                        <View
                          key={method}
                          style={[
                            { paddingVertical: 10, gap: 6 },
                            index > 0
                              ? {
                                  borderTopWidth: StyleSheet.hairlineWidth,
                                  borderTopColor: colors.border,
                                }
                              : null,
                          ]}
                        >
                          <View style={styles.rowBetween}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                              <Text style={styles.rowTitle}>{methodLabel(method)}</Text>
                              <Text style={styles.smallMuted}>{Math.round(share * 100)}%</Text>
                            </View>
                            <MoneyAmount
                              amountPaise={amount}
                              hideAmounts={hideAmounts}
                              style={styles.amount}
                            />
                          </View>
                          <ProgressBar
                            ratio={share}
                            trackColor={colors.surfaceAlt}
                            fillColor={colors.accent}
                            height={5}
                          />
                        </View>
                      );
                    })
                  )}
                </Card>

                {/* Recurring Commitments */}
                {activeRecurring.length > 0 ? (
                  <Card styles={styles}>
                    <SectionHeading title="Recurring commitments" divider styles={styles} />
                    {activeRecurring.slice(0, 6).map((item, index) => (
                      <View
                        key={item.id}
                        style={[styles.reportRow, index === 0 ? { borderTopWidth: 0 } : null]}
                      >
                        <View style={{ flex: 1 }}>
                          <Text style={styles.rowTitle} numberOfLines={1}>
                            {item.notes ||
                              categoryMap.get(item.categoryId)?.name ||
                              'Recurring payment'}
                          </Text>
                          <Text style={styles.smallMuted}>
                            {item.frequency[0].toUpperCase() + item.frequency.slice(1)} · Next{' '}
                            {formatDisplayDate(item.nextDueDate)}
                          </Text>
                        </View>
                        <MoneyAmount
                          amountPaise={item.amountPaise}
                          hideAmounts={hideAmounts}
                          style={[
                            styles.amount,
                            { color: item.type === 'income' ? colors.income : colors.expense },
                          ]}
                        />
                      </View>
                    ))}
                  </Card>
                ) : null}
              </>
            )}
          </>
        )}
      </ScrollView>
    </View>
  );
}
