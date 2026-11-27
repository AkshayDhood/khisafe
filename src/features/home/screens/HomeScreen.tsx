import { MaterialCommunityIcons } from '@expo/vector-icons';
import { memo, useMemo, type ReactNode } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { budgetProgressFromSpent, categoryExpenseTotals } from '../services/accounting';
import {
  monthlyBudgetPreview,
  shouldShowOverallBudget,
} from '../../budgets/helpers/budgetPresentation';
import {
  getHomeRecurringReminderPreview,
  hasHomeRecurringReminders,
} from '../services/recurringReminderPresentation';
import {
  pendingSmsReviewCount,
  shouldShowPendingSmsReview,
} from '../../sms-import/utils/smsReviewNavigation';
import { formatDisplayDate } from '../../../shared/utils/dates';
import { formatAccountSubtitle, groupActiveAccountsForHome } from '../services/accountOverview';
import Card from '../../../shared/components/Card/Card';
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
  onOpenAccount?: (accountId: string) => void;
  onOpenVault?: () => void;
  onOpenSettings: () => void;
  onOpenSmsReview: () => void;
  onManageRecurring: () => void;
  renderTransactionList: (items: LedgerTransaction[], compact?: boolean) => ReactNode;
  categoryTotals?: Map<string, number>;
  recentTransactions?: LedgerTransaction[];
  pendingSmsCount?: number;
  smsPermissionGranted: boolean;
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
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Pressable
          style={styles.headerIcon}
          onPress={onOpenTransactions}
          disabled={!onOpenTransactions}
          accessibilityRole="button"
          accessibilityLabel="All transactions"
          hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
        >
          <MaterialCommunityIcons name="magnify" size={23} color={colors.text} />
        </Pressable>
        <Pressable
          style={styles.headerIcon}
          onPress={onOpenVault}
          disabled={!onOpenVault}
          accessibilityRole="button"
          accessibilityLabel="Vault"
          hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
        >
          <MaterialCommunityIcons name="shield-lock-outline" size={22} color={colors.text} />
        </Pressable>
        <Pressable
          style={styles.headerIcon}
          onPress={onOpenSettings}
          disabled={!onOpenSettings}
          accessibilityRole="button"
          accessibilityLabel="Settings"
          hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
        >
          <MaterialCommunityIcons name="cog-outline" size={22} color={colors.text} />
        </Pressable>
      </View>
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
  const balancePlaceholder = { backgroundColor: '#FFFFFF', opacity: 0.3, borderRadius: 6 };
  return (
    <View
      style={styles.flex}
      accessibilityLabel="Loading your expense data"
      accessibilityState={{ busy: true }}
    >
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <HomeHeader styles={styles} colors={colors} />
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
        <View style={[styles.card, styles.smsReviewHomeCard]}>
          <View style={styles.transactionDescription}>
            <Text style={styles.rowTitle}>Bank SMS Pending Review</Text>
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
  onOpenAccount,
  onOpenVault,
  onOpenSettings,
  onOpenSmsReview,
  onManageRecurring,
  renderTransactionList,
  categoryTotals: categoryTotalsProp,
  recentTransactions,
  pendingSmsCount: pendingSmsCountProp,
  smsPermissionGranted,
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
  const pendingSmsCount = useMemo(
    () => pendingSmsCountProp ?? pendingSmsReviewCount(snapshot.pendingSmsTransactions),
    [pendingSmsCountProp, snapshot.pendingSmsTransactions],
  );
  const availableBalance = useMemo(
    () =>
      accountBalances
        .filter(({ account }) => account.type !== 'credit_card' && !account.isArchived)
        .reduce((sum, item) => sum + item.balance, 0),
    [accountBalances],
  );
  const { cashAccounts, bankAccounts, creditCardAccounts } = useMemo(
    () => groupActiveAccountsForHome(accountBalances),
    [accountBalances],
  );

  return (
    <View style={styles.flex}>
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <HomeHeader
          styles={styles}
          colors={colors}
          onOpenTransactions={onOpenTransactions}
          onOpenVault={onOpenVault}
          onOpenSettings={onOpenSettings}
        />

        <View style={styles.balanceCard}>
          <Text style={styles.balanceLabel}>Available balance</Text>
          <Pressable
            onPress={toggleShowFullBalance}
            accessibilityRole="button"
            accessibilityLabel="Toggle balance visibility"
          >
            <MoneyAmount
              amountPaise={availableBalance}
              hideAmounts={snapshot.hideAmounts}
              compact={!showFullBalance}
              style={styles.balanceValue}
            />
          </Pressable>
          <View style={styles.summaryLine}>
            <SummaryItem
              label="Income this month"
              amountPaise={totals?.incomePaise ?? 0}
              hideAmounts={snapshot.hideAmounts}
              color="#B6F1DF"
            />
            <SummaryItem
              label="Expenses this month"
              amountPaise={totals?.expensePaise ?? 0}
              hideAmounts={snapshot.hideAmounts}
              color="#FFD0C7"
            />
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

        {shouldShowPendingSmsReview(smsPermissionGranted) && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Bank SMS Pending Review, ${pendingSmsCount} pending`}
            onPress={() => onOpenSmsReview()}
          >
            <View style={[styles.card, styles.smsReviewHomeCard]}>
              <View style={styles.transactionDescription}>
                <Text style={styles.rowTitle}>Bank SMS Pending Review</Text>
                <Text style={styles.smallMuted}>
                  {pendingSmsCount} {pendingSmsCount === 1 ? 'transaction' : 'transactions'} to
                  review
                </Text>
              </View>
              <MaterialCommunityIcons name="chevron-right" size={22} color={colors.accent} />
            </View>
          </Pressable>
        )}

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
                      <Text style={[styles.smallMuted, progress.exceeded && styles.negative]}>
                        {progress.percentUsed}% {progress.exceeded ? '· Over budget' : ''}
                      </Text>
                    </View>
                    <View style={styles.progressTrack}>
                      <View
                        style={[
                          styles.progressFill,
                          {
                            width: `${ratio * 100}%`,
                            backgroundColor: progress.exceeded ? colors.danger : colors.accent,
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
            <Pressable onPress={toggleShowAllBudgets} accessibilityRole="button">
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
              return (
                <View key={id} style={styles.budgetRow}>
                  <View style={styles.rowBetween}>
                    <Text style={styles.rowTitle}>{category?.name ?? 'Other'}</Text>
                    <MoneyAmount
                      amountPaise={amount}
                      hideAmounts={snapshot.hideAmounts}
                      style={styles.smallMuted}
                    />
                  </View>
                  <View style={styles.progressTrack}>
                    <View
                      style={[
                        styles.progressFill,
                        {
                          width: `${Math.max(3, (amount / max) * 100)}%`,
                          backgroundColor: category?.color ?? colors.accent,
                        },
                      ]}
                    />
                  </View>
                </View>
              );
            })
          )}
        </Card>

        <Card styles={styles}>
          <SectionHeading title="My Accounts" styles={styles} />
          {cashAccounts.length === 0 &&
          bankAccounts.length === 0 &&
          creditCardAccounts.length === 0 ? (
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
                      <View style={[styles.categoryDot, { backgroundColor: colors.accentSoft }]}>
                        <MaterialCommunityIcons
                          name="wallet-outline"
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
                      <MoneyAmount
                        amountPaise={balance}
                        hideAmounts={snapshot.hideAmounts}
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
                      <MoneyAmount
                        amountPaise={balance}
                        hideAmounts={snapshot.hideAmounts}
                        style={styles.amount}
                      />
                    </Pressable>
                  ))}
                </View>
              )}
              {creditCardAccounts.length > 0 && (
                <View
                  style={
                    cashAccounts.length > 0 || bankAccounts.length > 0
                      ? { marginTop: 10 }
                      : undefined
                  }
                >
                  <Text style={styles.eyebrow}>CREDIT CARDS</Text>
                  {creditCardAccounts.map(({ account, outstandingDue }) => (
                    <Pressable
                      key={account.id}
                      accessibilityRole="button"
                      accessibilityLabel={`${account.name}, ${formatAccountSubtitle(account)}`}
                      style={[styles.transactionRow, styles.compactRow]}
                      onPress={() => onOpenAccount?.(account.id)}
                    >
                      <View style={[styles.categoryDot, { backgroundColor: colors.accentSoft }]}>
                        <MaterialCommunityIcons
                          name="credit-card-outline"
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
                      <View style={{ alignItems: 'flex-end' }}>
                        <MoneyAmount
                          amountPaise={outstandingDue}
                          hideAmounts={snapshot.hideAmounts}
                          style={styles.amount}
                        />
                        <Text style={styles.smallMuted}>Due</Text>
                      </View>
                    </Pressable>
                  ))}
                </View>
              )}
            </View>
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
