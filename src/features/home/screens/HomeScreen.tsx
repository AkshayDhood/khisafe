import { MaterialCommunityIcons } from '@expo/vector-icons';
import { memo, useMemo, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { budgetProgressFromSpent, categoryExpenseTotals } from '../services/accounting';
import {
  monthlyBudgetPreview,
  shouldShowOverallBudget,
} from '../../budgets/helpers/budgetPresentation';
import {
  getHomeRecurringReminderPreview,
  hasHomeRecurringReminders,
} from '../services/recurringReminderPresentation';
import { pendingTransactionCount } from '../../pending-transactions/utils/pendingTransactionNavigation';
import { formatDisplayDate } from '../../../shared/utils/dates';
import { formatAccountSubtitle, groupActiveAccountsForHome } from '../services/accountOverview';
import HeaderActions from '../../../shared/components/HeaderActions/HeaderActions';
import StickyScreenHeader from '../../../shared/components/StickyScreenHeader/StickyScreenHeader';
import Card from '../../../shared/components/Card/Card';
import ProgressBar from '../../../shared/components/Charts/ProgressBar';
import EmptyState from '../../../shared/components/EmptyState/EmptyState';
import MetricCard from '../../../shared/components/MetricCard/MetricCard';
import MoneyAmount from '../../../shared/components/MoneyAmount/MoneyAmount';
import OverallBudgetRow from '../../../app/components/OverallBudgetRow/OverallBudgetRow';
import SectionHeading from '../../../shared/components/SectionHeading/SectionHeading';
import SummaryItem from '../../../shared/components/SummaryItem/SummaryItem';
import type { KhisafeSnapshot } from '../../../shared/types/appTypes';
import type {
  Account,
  Category,
  DateRange,
  LedgerTransaction,
  RecurringTransaction,
} from '../../../shared/types/domain';
import type { Palette, makeStyles } from '../../../shared/theme/makeStyles';

type Totals = { incomePaise: number; expensePaise: number };
type Props = {
  snapshot: KhisafeSnapshot;
  styles: ReturnType<typeof makeStyles>;
  colors: Palette;
  accountBalances: { account: Account; balance: number }[];
  totals: Totals | null;
  dailyTotals: Totals | null;
  dues: number;
  lentAndBorrowed: { lentPaise: number; borrowedPaise: number };
  monthRange: DateRange;
  currentDate: string;
  categoryMap: ReadonlyMap<string, Category>;
  showAllCategories: boolean;
  showAllBudgets: boolean;
  showFullBalance: boolean;
  toggleShowAllCategories: () => void;
  toggleShowAllBudgets: () => void;
  toggleShowFullBalance: () => void;
  navigateToTransactionPreset: (preset: 'today-spending' | 'credit-card-dues') => void;
  navigateToLoansDetails: (path: 'lent' | 'borrowed' | 'settled') => void;
  confirmRecurring: (item: RecurringTransaction) => void;
  addBudget: () => void;
  onOpenTransactions: () => void;
  onOpenVault?: () => void;
  onOpenSettings: () => void;
  onOpenPendingTransactions: () => void;
  onManageRecurring: () => void;
  renderTransactionList: (items: LedgerTransaction[], compact?: boolean) => ReactNode;
  categoryTotals?: Map<string, number>;
  recentTransactions?: LedgerTransaction[];
  pendingTransactionCount?: number;
};

const HomeHeader = memo(function HomeHeader({
  styles,
  colors,
  onOpenTransactions,
  onOpenVault,
  onOpenSettings,
}: {
  styles: ReturnType<typeof makeStyles>;
  colors: Palette;
  onOpenTransactions?: () => void;
  onOpenVault?: () => void;
  onOpenSettings?: () => void;
}) {
  return (
    <View style={styles.header}>
      <View>
        <Text style={styles.eyebrow}>YOUR MONEY, IN ONE PLACE</Text>
        <Text style={styles.pageTitle}>Overview</Text>
      </View>
      <HeaderActions
        styles={styles}
        colors={colors}
        onSearch={onOpenTransactions ?? (() => undefined)}
        onOpenVault={onOpenVault ?? (() => undefined)}
        onOpenSettings={onOpenSettings ?? (() => undefined)}
      />
    </View>
  );
});

export function HomeLoading({
  styles,
  colors,
}: {
  styles: ReturnType<typeof makeStyles>;
  colors: Palette;
}) {
  const placeholder = { backgroundColor: colors.surfaceAlt, borderRadius: 6 };
  const balancePlaceholder = { backgroundColor: colors.onAccent, opacity: 0.3, borderRadius: 6 };
  return (
    <View
      style={styles.flex}
      accessibilityLabel="Loading your expense data"
      accessibilityState={{ busy: true }}
    >
      <StickyScreenHeader>
        <HomeHeader styles={styles} colors={colors} />
      </StickyScreenHeader>
      <ScrollView
        contentContainerStyle={[styles.content, { paddingTop: 4 }]}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.balanceCard}>
          <Text style={styles.balanceLabel}>Available balance</Text>
          <View style={[balancePlaceholder, { width: 150, height: 38, marginTop: 6 }]} />
          <View style={styles.summaryLine}>
            {['Income this month', 'Expenses this month'].map((label) => (
              <View key={label} style={styles.summaryItem}>
                <Text style={styles.summaryLabel}>{label}</Text>
                <View style={[balancePlaceholder, { width: 85, height: 18 }]} />
              </View>
            ))}
          </View>
        </View>
        <View style={styles.metricGrid}>
          {["Today's spending", 'Credit card dues', 'Money lent', 'Money borrowed'].map((title) => (
            <View key={title} style={styles.metricCard}>
              <View style={[placeholder, { width: 19, height: 19, marginBottom: 8 }]} />
              <Text style={styles.metricTitle}>{title}</Text>
              <View style={[placeholder, { width: 80, height: 19, marginTop: 3 }]} />
            </View>
          ))}
        </View>
        <View style={[styles.card, styles.pendingTransactionsHomeCard]}>
          <View style={styles.transactionDescription}>
            <Text style={styles.rowTitle}>Pending Transactions</Text>
            <View style={[placeholder, { width: 125, height: 14, marginTop: 4 }]} />
          </View>
        </View>
        {['Monthly Budget', 'Spending by category', 'Recent transactions'].map((title) => (
          <Card key={title} styles={styles}>
            <SectionHeading title={title} styles={styles} />
            <View style={[placeholder, { width: '75%', height: 16, marginTop: 10 }]} />
            <View style={[placeholder, { width: '50%', height: 12, marginTop: 10 }]} />
          </Card>
        ))}
      </ScrollView>
    </View>
  );
}

export default function HomeScreen({
  snapshot,
  styles,
  colors,
  accountBalances,
  totals,
  dailyTotals,
  dues,
  lentAndBorrowed,
  monthRange,
  currentDate,
  categoryMap,
  showAllCategories,
  showAllBudgets,
  showFullBalance,
  toggleShowAllCategories,
  toggleShowAllBudgets,
  toggleShowFullBalance,
  navigateToTransactionPreset,
  navigateToLoansDetails,
  confirmRecurring,
  addBudget,
  onOpenTransactions,
  onOpenVault,
  onOpenSettings,
  onOpenPendingTransactions,
  onManageRecurring,
  renderTransactionList,
  categoryTotals: categoryTotalsProp,
  recentTransactions,
  pendingTransactionCount: pendingTransactionCountProp,
}: Props) {
  const categoryTotals =
    categoryTotalsProp ?? categoryExpenseTotals(snapshot.transactions, monthRange);
  const topCategories = useMemo(
    () =>
      [...categoryTotals.entries()]
        .filter(([, amount]) => amount > 0)
        .sort((left, right) => right[1] - left[1]),
    [categoryTotals],
  );
  const shownCategories = useMemo(
    () => (showAllCategories ? topCategories : topCategories.slice(0, 3)),
    [showAllCategories, topCategories],
  );
  const budgetPreview = useMemo(
    () =>
      monthlyBudgetPreview(snapshot.budgets, snapshot.overallMonthlyBudgetPaise, showAllBudgets),
    [snapshot.budgets, snapshot.overallMonthlyBudgetPaise, showAllBudgets],
  );
  const recurringPreview = useMemo(
    () => getHomeRecurringReminderPreview(snapshot.recurring),
    [snapshot.recurring],
  );
  const pendingCount = useMemo(
    () => pendingTransactionCountProp ?? pendingTransactionCount(snapshot.pendingTransactions),
    [pendingTransactionCountProp, snapshot.pendingTransactions],
  );
  const availableBalance = useMemo(
    () =>
      accountBalances
        .filter(({ account }) => account.type !== 'credit_card' && !account.isArchived)
        .reduce((sum, item) => sum + item.balance, 0),
    [accountBalances],
  );
  const netCashFlow = useMemo(
    () => (totals ? totals.incomePaise - totals.expensePaise : null),
    [totals],
  );
  const savingsRate = useMemo(() => {
    if (!totals || totals.incomePaise <= 0) return null;
    return Math.round(((totals.incomePaise - totals.expensePaise) / totals.incomePaise) * 100);
  }, [totals]);
  const totalCategorySpending = useMemo(
    () => topCategories.reduce((sum, [, amount]) => sum + amount, 0),
    [topCategories],
  );
  return (
    <View style={styles.flex}>
      <StickyScreenHeader>
        <HomeHeader
          styles={styles}
          colors={colors}
          onOpenTransactions={onOpenTransactions}
          onOpenVault={onOpenVault}
          onOpenSettings={onOpenSettings}
        />
      </StickyScreenHeader>
      <ScrollView
        contentContainerStyle={[styles.content, { paddingTop: 4 }]}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.balanceCard}>
          <View style={styles.rowBetween}>
            <Text style={styles.balanceLabel}>Total available balance</Text>
            {savingsRate !== null ? (
              <View
                style={{
                  backgroundColor: colors.heroBadgeFill,
                  paddingHorizontal: 9,
                  paddingVertical: 3,
                  borderRadius: 10,
                }}
              >
                <Text style={{ color: colors.onAccent, fontSize: 11, fontWeight: '700' }}>
                  {savingsRate >= 0 ? `${savingsRate}% saved` : `${Math.abs(savingsRate)}% deficit`}
                </Text>
              </View>
            ) : null}
          </View>
          <Pressable
            onPress={toggleShowFullBalance}
            accessibilityRole="button"
            accessibilityLabel="Toggle balance visibility"
          >
            <MoneyAmount
              amountPaise={availableBalance}
              hideAmounts={snapshot.hideAmounts}
              compact={!showFullBalance}
              align="start"
              style={styles.balanceValue}
            />
          </Pressable>
          <View style={styles.summaryLine}>
            <SummaryItem
              label="Income"
              amountPaise={totals?.incomePaise ?? 0}
              hideAmounts={snapshot.hideAmounts}
              color={colors.heroPositive}
            />
            <SummaryItem
              label="Expenses"
              amountPaise={totals?.expensePaise ?? 0}
              hideAmounts={snapshot.hideAmounts}
              color={colors.heroNegative}
            />
            {netCashFlow !== null ? (
              <SummaryItem
                label="Net flow"
                amountPaise={netCashFlow}
                hideAmounts={snapshot.hideAmounts}
                color={netCashFlow < 0 ? colors.heroNegative : colors.onAccent}
              />
            ) : null}
          </View>
        </View>

        <View style={styles.metricGrid}>
          <MetricCard
            title="Today's spending"
            amountPaise={dailyTotals?.expensePaise ?? 0}
            hideAmounts={snapshot.hideAmounts}
            icon="calendar-today"
            styles={styles}
            onPress={() => navigateToTransactionPreset('today-spending')}
          />
          <MetricCard
            title="Credit card dues"
            amountPaise={dues}
            hideAmounts={snapshot.hideAmounts}
            icon="credit-card-outline"
            styles={styles}
            onPress={() => navigateToTransactionPreset('credit-card-dues')}
          />
          <MetricCard
            title="Money lent"
            amountPaise={lentAndBorrowed.lentPaise}
            hideAmounts={snapshot.hideAmounts}
            icon="arrow-up-right"
            styles={styles}
            onPress={() => navigateToLoansDetails('lent')}
          />
          <MetricCard
            title="Money borrowed"
            amountPaise={lentAndBorrowed.borrowedPaise}
            hideAmounts={snapshot.hideAmounts}
            icon="arrow-down-left"
            styles={styles}
            onPress={() => navigateToLoansDetails('borrowed')}
          />
        </View>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Pending Transactions, ${pendingCount} pending`}
          onPress={() => onOpenPendingTransactions()}
          style={({ pressed }) => [pressed && { opacity: 0.85, transform: [{ scale: 0.99 }] }]}
        >
          <View style={[styles.card, styles.pendingTransactionsHomeCard]}>
            <View style={styles.pendingIconBadge}>
              <MaterialCommunityIcons
                name="inbox-arrow-down-outline"
                size={20}
                color={colors.accent}
              />
            </View>
            <View style={styles.transactionDescription}>
              <Text style={styles.rowTitle}>Pending Transactions</Text>
              <Text style={styles.smallMuted}>
                {pendingCount} {pendingCount === 1 ? 'transaction' : 'transactions'} to review
              </Text>
            </View>
            {pendingCount > 0 ? (
              <View style={styles.pendingCountPill}>
                <Text style={styles.pendingCountPillText}>{pendingCount}</Text>
              </View>
            ) : null}
            <MaterialCommunityIcons name="chevron-right" size={22} color={colors.accent} />
          </View>
        </Pressable>

        {hasHomeRecurringReminders(snapshot.recurring) && (
          <Card styles={styles}>
            <SectionHeading
              title="Recurring Reminders"
              actionLabel="Manage"
              onAction={() => onManageRecurring()}
              styles={styles}
            />
            {recurringPreview.map((item) => (
              <Pressable
                key={item.id}
                style={styles.reminderRow}
                onPress={() =>
                  item.isActive && item.nextDueDate <= currentDate && confirmRecurring(item)
                }
              >
                <View style={styles.transactionDescription}>
                  <Text style={styles.rowTitle}>
                    {item.notes ||
                      categoryMap.get(item.categoryId)?.name ||
                      'Recurring transaction'}
                  </Text>
                  <Text style={styles.smallMuted}>
                    {item.isActive ? `Next ${formatDisplayDate(item.nextDueDate)}` : 'Inactive'}
                    {item.isActive && item.nextDueDate <= currentDate
                      ? ' · Tap to review and create'
                      : ''}
                  </Text>
                </View>
                <MoneyAmount
                  amountPaise={item.amountPaise}
                  hideAmounts={snapshot.hideAmounts}
                  style={styles.amount}
                />
              </Pressable>
            ))}
          </Card>
        )}

        <Card styles={styles}>
          <SectionHeading
            title="Monthly Budget"
            actionLabel="Edit budget"
            onAction={addBudget}
            styles={styles}
          />
          {shouldShowOverallBudget(snapshot.overallMonthlyBudgetPaise) && (
            <OverallBudgetRow
              title="Monthly Budget"
              spentPaise={Math.max(0, totals?.expensePaise ?? 0)}
              amountPaise={snapshot.overallMonthlyBudgetPaise!}
              hideAmounts={snapshot.hideAmounts}
              styles={styles}
              colors={colors}
            />
          )}
          {budgetPreview.visibleBudgets.length > 0
            ? budgetPreview.visibleBudgets.map((budget) => {
                const spentPaise = categoryTotals.get(budget.categoryId) ?? 0;
                const progress = budgetProgressFromSpent(budget, spentPaise);
                const category = categoryMap.get(budget.categoryId);
                const ratio = Math.min(1, Math.max(0, progress.percentUsed / 100));
                return (
                  <View key={budget.id} style={styles.budgetRow}>
                    <View style={styles.rowBetween}>
                      <Text style={styles.rowTitle}>{category?.name ?? 'Category'}</Text>
                      <Text
                        style={[
                          styles.smallMuted,
                          progress.exceeded
                            ? styles.negative
                            : ratio >= 0.8
                              ? { color: colors.warning, fontWeight: '700' }
                              : null,
                        ]}
                      >
                        {progress.percentUsed}% {progress.exceeded ? '· Over budget' : ''}
                      </Text>
                    </View>
                    <View style={styles.progressTrack}>
                      <View
                        style={[
                          styles.progressFill,
                          {
                            width: `${ratio * 100}%`,
                            backgroundColor: progress.exceeded
                              ? colors.danger
                              : ratio >= 0.8
                                ? colors.warning
                                : colors.accent,
                          },
                        ]}
                      />
                    </View>
                    <View style={styles.budgetAmountLine}>
                      <MoneyAmount
                        amountPaise={progress.spentPaise}
                        hideAmounts={snapshot.hideAmounts}
                        style={styles.smallMuted}
                      />
                      <Text style={styles.smallMuted}>spent of</Text>
                      <MoneyAmount
                        amountPaise={budget.amountPaise}
                        hideAmounts={snapshot.hideAmounts}
                        style={styles.smallMuted}
                      />
                      <Text style={styles.smallMuted}>·</Text>
                      <MoneyAmount
                        amountPaise={progress.remainingPaise}
                        hideAmounts={snapshot.hideAmounts}
                        style={styles.smallMuted}
                      />
                      <Text style={styles.smallMuted}>left</Text>
                    </View>
                  </View>
                );
              })
            : null}
          {budgetPreview.hasMoreBudgets && (
            <Pressable
              onPress={toggleShowAllBudgets}
              accessibilityRole="button"
              style={{ paddingTop: 12, alignSelf: 'flex-start' }}
            >
              <Text style={styles.sectionAction}>
                {showAllBudgets ? 'Show less' : 'See all budgets'}
              </Text>
            </Pressable>
          )}
        </Card>

        <Card styles={styles}>
          <SectionHeading
            title="Spending by category"
            actionLabel={
              topCategories.length > 3 ? (showAllCategories ? 'Show less' : 'See all') : undefined
            }
            onAction={toggleShowAllCategories}
            styles={styles}
          />
          {topCategories.length === 0 ? (
            <EmptyState
              title="Nothing spent this month"
              body="Add an expense to see your category breakdown."
            />
          ) : (
            shownCategories.map(([id, amount]) => {
              const category = categoryMap.get(id);
              const max = topCategories[0]?.[1] ?? amount;
              const sharePct =
                totalCategorySpending > 0 ? Math.round((amount / totalCategorySpending) * 100) : 0;
              return (
                <View key={id} style={styles.budgetRow}>
                  <View style={styles.rowBetween}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 }}>
                      <View
                        style={{
                          width: 8,
                          height: 8,
                          borderRadius: 4,
                          backgroundColor: category?.color ?? colors.accent,
                        }}
                      />
                      <Text style={styles.rowTitle} numberOfLines={1}>
                        {category?.name ?? 'Other'}
                      </Text>
                      <Text style={styles.smallMuted}>{sharePct}%</Text>
                    </View>
                    <MoneyAmount
                      amountPaise={amount}
                      hideAmounts={snapshot.hideAmounts}
                      style={[styles.smallMuted, { fontWeight: '700', color: colors.text }]}
                    />
                  </View>
                  <ProgressBar
                    ratio={max > 0 ? amount / max : 0}
                    trackColor={colors.surfaceAlt}
                    fillColor={category?.color ?? colors.accent}
                    height={7}
                  />
                </View>
              );
            })
          )}
        </Card>

        <Card styles={styles}>
          <SectionHeading
            title="Recent transactions"
            actionLabel="See all"
            onAction={() => onOpenTransactions()}
            styles={styles}
          />
          {renderTransactionList(recentTransactions ?? snapshot.transactions.slice(0, 6), true)}
        </Card>
      </ScrollView>
    </View>
  );
}

export function AccountsCard({
  accountBalances,
  hideAmounts,
  styles,
  colors,
  onOpenAccount,
  showTotalAvailable = false,
}: {
  accountBalances: { account: Account; balance: number }[];
  hideAmounts: boolean;
  styles: ReturnType<typeof makeStyles>;
  colors: Palette;
  onOpenAccount?: (accountId: string) => void;
  showTotalAvailable?: boolean;
}) {
  const { cashAccounts, bankAccounts, creditCardAccounts } = useMemo(
    () => groupActiveAccountsForHome(accountBalances),
    [accountBalances],
  );
  const totalAvailable = useMemo(
    () => [...cashAccounts, ...bankAccounts].reduce((sum, item) => sum + item.balance, 0),
    [cashAccounts, bankAccounts],
  );

  return (
    <Card styles={styles}>
      <SectionHeading title="My Accounts" styles={styles} />
      {cashAccounts.length === 0 && bankAccounts.length === 0 && creditCardAccounts.length === 0 ? (
        <EmptyState
          title="No active accounts"
          body="Add a cash, bank, or card account in Settings."
        />
      ) : (
        <View>
          {cashAccounts.length > 0 && (
            <View>
              <Text style={styles.eyebrow}>CASH</Text>
              {cashAccounts.map(({ account, balance }) => (
                <Pressable
                  key={account.id}
                  accessibilityRole="button"
                  accessibilityLabel={`${account.name}, ${formatAccountSubtitle(account)}`}
                  style={[styles.transactionRow, styles.compactRow]}
                  onPress={() => onOpenAccount?.(account.id)}
                >
                  <View style={[styles.categoryDot, { backgroundColor: colors.positiveSoft }]}>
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
                  <MoneyAmount
                    amountPaise={balance}
                    hideAmounts={hideAmounts}
                    style={styles.amount}
                  />
                </Pressable>
              ))}
            </View>
          )}
          {bankAccounts.length > 0 && (
            <View style={cashAccounts.length > 0 ? { marginTop: 10 } : undefined}>
              <Text style={styles.eyebrow}>BANK ACCOUNTS</Text>
              {bankAccounts.map(({ account, balance }) => (
                <Pressable
                  key={account.id}
                  accessibilityRole="button"
                  accessibilityLabel={`${account.name}, ${formatAccountSubtitle(account)}`}
                  style={[styles.transactionRow, styles.compactRow]}
                  onPress={() => onOpenAccount?.(account.id)}
                >
                  <View style={[styles.categoryDot, { backgroundColor: colors.accentSoft }]}>
                    <MaterialCommunityIcons name="bank-outline" size={18} color={colors.accent} />
                  </View>
                  <View style={styles.transactionDescription}>
                    <Text numberOfLines={1} style={styles.rowTitle}>
                      {account.name}
                    </Text>
                    <Text numberOfLines={1} style={styles.smallMuted}>
                      {formatAccountSubtitle(account)}
                    </Text>
                  </View>
                  <MoneyAmount
                    amountPaise={balance}
                    hideAmounts={hideAmounts}
                    style={styles.amount}
                  />
                </Pressable>
              ))}
            </View>
          )}
          {creditCardAccounts.length > 0 && (
            <View
              style={
                cashAccounts.length > 0 || bankAccounts.length > 0 ? { marginTop: 12 } : undefined
              }
            >
              <Text style={[styles.eyebrow, { marginBottom: 4 }]}>
                CREDIT CARDS · {creditCardAccounts.length}
              </Text>
              {creditCardAccounts.map(({ account, outstandingDue }) => {
                const hasLimit = (account.creditLimitPaise ?? 0) > 0;
                const limit = account.creditLimitPaise ?? 0;
                const ratio = hasLimit ? outstandingDue / limit : 0;
                const available = hasLimit ? Math.max(0, limit - outstandingDue) : null;
                return (
                  <Pressable
                    key={account.id}
                    accessibilityRole="button"
                    accessibilityLabel={`${account.name}, ${formatAccountSubtitle(account)}`}
                    style={[
                      {
                        borderBottomWidth: StyleSheet.hairlineWidth,
                        borderBottomColor: colors.border,
                        paddingVertical: 10,
                        gap: hasLimit ? 8 : 0,
                      },
                    ]}
                    onPress={() => onOpenAccount?.(account.id)}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 11 }}>
                      <View style={[styles.categoryDot, { backgroundColor: colors.dangerSoft }]}>
                        <MaterialCommunityIcons
                          name="credit-card-outline"
                          size={18}
                          color={colors.danger}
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
                      <View style={{ alignItems: 'flex-end' }}>
                        <MoneyAmount
                          amountPaise={outstandingDue}
                          hideAmounts={hideAmounts}
                          style={[
                            styles.amount,
                            outstandingDue > 0 ? { color: colors.danger } : null,
                          ]}
                        />
                        <Text style={styles.smallMuted}>
                          {hasLimit ? `${Math.round(ratio * 100)}% used` : 'Due'}
                        </Text>
                      </View>
                    </View>
                    {hasLimit && available !== null ? (
                      <View style={{ gap: 4, paddingLeft: 49 }}>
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
              })}
            </View>
          )}
          {showTotalAvailable && (cashAccounts.length > 0 || bankAccounts.length > 0) ? (
            <View
              style={[
                styles.reportRow,
                {
                  borderTopWidth: StyleSheet.hairlineWidth,
                  borderTopColor: colors.border,
                  paddingTop: 12,
                  marginTop: 6,
                },
              ]}
            >
              <Text style={[styles.rowTitle, { fontWeight: '800' }]}>Total available</Text>
              <MoneyAmount
                amountPaise={totalAvailable}
                hideAmounts={hideAmounts}
                style={[
                  styles.amount,
                  {
                    fontWeight: '800',
                    color: totalAvailable < 0 ? colors.danger : colors.text,
                  },
                ]}
              />
            </View>
          ) : null}
        </View>
      )}
    </Card>
  );
}
