import { MaterialCommunityIcons } from '@expo/vector-icons';
import type { ReactNode } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { budgetProgress, categoryExpenseTotals } from '../services/accounting';
import {
  monthlyBudgetPreview,
  shouldShowOverallBudget,
} from '../../budgets/helpers/budgetPresentation';
import {
  getHomeRecurringReminderPreview,
  hasHomeRecurringReminders,
} from '../services/recurringReminderPresentation';
import { pendingSmsReviewCount } from '../../sms-import/utils/smsReviewNavigation';
import { formatDisplayDate } from '../../../shared/utils/dates';
import Card from '../../../shared/components/Card/Card';
import EmptyState from '../../../shared/components/EmptyState/EmptyState';
import MetricCard from '../../../shared/components/MetricCard/MetricCard';
import MoneyAmount from '../../../shared/components/MoneyAmount/MoneyAmount';
import OverallBudgetRow from '../../../app/components/OverallBudgetRow/OverallBudgetRow';
import SectionHeading from '../../../shared/components/SectionHeading/SectionHeading';
import SummaryItem from '../../../shared/components/SummaryItem/SummaryItem';
import type { PaisaSnapshot } from '../../../shared/types/appTypes';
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
  snapshot: PaisaSnapshot;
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
  confirmRecurring: (item: RecurringTransaction) => void;
  addBudget: () => void;
  onOpenTransactions: () => void;
  onOpenSettings: () => void;
  onOpenSmsReview: () => void;
  onManageRecurring: () => void;
  renderTransactionList: (items: LedgerTransaction[], compact?: boolean) => ReactNode;
};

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
  confirmRecurring,
  addBudget,
  onOpenTransactions,
  onOpenSettings,
  onOpenSmsReview,
  onManageRecurring,
  renderTransactionList,
}: Props) {
  const categoryTotals = categoryExpenseTotals(snapshot.transactions, monthRange);
  const topCategories = [...categoryTotals.entries()]
    .filter(([, amount]) => amount > 0)
    .sort((left, right) => right[1] - left[1]);
  const shownCategories = showAllCategories ? topCategories : topCategories.slice(0, 3);
  const budgetPreview = monthlyBudgetPreview(
    snapshot.budgets,
    snapshot.overallMonthlyBudgetPaise,
    showAllBudgets,
  );
  const recurringPreview = getHomeRecurringReminderPreview(snapshot.recurring);
  const pendingSmsCount = pendingSmsReviewCount(snapshot.pendingSmsTransactions);
  return (
    <View style={styles.flex}>
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <View style={styles.header}>
          <View>
            <Text style={styles.eyebrow}>YOUR MONEY, IN ONE PLACE</Text>
            <Text style={styles.pageTitle}>Overview</Text>
          </View>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Pressable
              style={styles.headerIcon}
              onPress={() => onOpenTransactions()}
              accessibilityLabel="All transactions"
            >
              <MaterialCommunityIcons name="magnify" size={23} color={colors.text} />
            </Pressable>
            <Pressable
              style={styles.headerIcon}
              onPress={() => onOpenSettings()}
              accessibilityLabel="Settings"
            >
              <MaterialCommunityIcons name="cog-outline" size={22} color={colors.text} />
            </Pressable>
          </View>
        </View>

        <View style={styles.balanceCard}>
          <Text style={styles.balanceLabel}>Available balance</Text>
          <Pressable onPress={toggleShowFullBalance}>
            <MoneyAmount
              amountPaise={accountBalances
                .filter(({ account }) => account.type !== 'credit_card' && !account.isArchived)
                .reduce((sum, item) => sum + item.balance, 0)}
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
          />
          <MetricCard
            title="Money borrowed"
            amountPaise={lentAndBorrowed.borrowedPaise}
            hideAmounts={snapshot.hideAmounts}
            icon="arrow-down-left"
            styles={styles}
          />
        </View>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Bank SMS Pending Review, ${pendingSmsCount} pending`}
          onPress={() => onOpenSmsReview()}
        >
          <View style={[styles.card, styles.smsReviewHomeCard]}>
            <View style={styles.transactionDescription}>
              <Text style={styles.rowTitle}>Bank SMS Pending Review</Text>
              <Text style={styles.smallMuted}>
                {pendingSmsCount} {pendingSmsCount === 1 ? 'transaction' : 'transactions'} to review
              </Text>
            </View>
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
                const progress = budgetProgress(budget, snapshot.transactions);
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
          <SectionHeading
            title="Recent transactions"
            actionLabel="See all"
            onAction={() => onOpenTransactions()}
            styles={styles}
          />
          {renderTransactionList(snapshot.transactions.slice(0, 6), true)}
        </Card>
      </ScrollView>
    </View>
  );
}
