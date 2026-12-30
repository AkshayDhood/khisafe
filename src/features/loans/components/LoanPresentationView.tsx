import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Pressable, ScrollView, Text, View } from 'react-native';
import Card from '../../../shared/components/Card/Card';
import EmptyState from '../../../shared/components/EmptyState/EmptyState';
import HeaderActions from '../../../shared/components/HeaderActions/HeaderActions';
import MetricCard from '../../../shared/components/MetricCard/MetricCard';
import MoneyAmount from '../../../shared/components/MoneyAmount/MoneyAmount';
import SectionHeading from '../../../shared/components/SectionHeading/SectionHeading';
import Button from '../../../shared/components/Button/Button';
import type { Palette, makeStyles } from '../../../shared/theme/makeStyles';
import type { Loan, LoanDirection, LoanEmiSchedule } from '../../../shared/types/domain';
import { formatDisplayDate } from '../../../shared/utils/dates';
import { formatPaise } from '../../../shared/utils/format';

export type LoanAdditionalHistoryView = {
  id: string;
  localDate: string;
  note: string;
  amountPaise: number;
};

export type LoanRepaymentHistoryView = {
  id: string;
  localDate: string;
  note: string;
  remainingBalancePaise: number;
  amountPaise: number;
};

export type LoanCardView = {
  loan: Loan;
  direction: LoanDirection | 'settled';
  outstandingPaise: number;
  settledAmountPaise: number;
  emiSchedule: LoanEmiSchedule | null;
  missedEntriesAmountPaise: number;
  missedInstalmentCount: number;
  overdue: boolean;
  settled: boolean;
  historyExpanded: boolean;
  additionalExpanded: boolean;
  additionalHistory: LoanAdditionalHistoryView[];
  repaymentHistory: LoanRepaymentHistoryView[];
  additionalHistoryCount: number;
  repaymentHistoryCount: number;
};

export type LoanGroupView = {
  direction: LoanDirection | 'settled';
  title: string;
  emptyTitle: string;
  emptyBody: string;
  loans: LoanCardView[];
  showSeeAll: boolean;
};

export function LoanPresentationView({
  styles,
  colors,
  hideAmounts,
  showLoansDetails,
  loansDetailsTitle,
  lentAndBorrowed,
  loading,
  groups,
  onBack,
  onNavigateToDetails,
  onNavigateVault,
  onNavigateSettings,
  onAddLoan,
  onAddAmount,
  onEditLoan,
  onRecordRepayment,
  onReopenLoan,
  onToggleAdditionalHistory,
  onToggleRepaymentHistory,
  onDeleteRepayment,
  onDeleteLoan,
}: {
  styles: ReturnType<typeof makeStyles>;
  colors: Palette;
  hideAmounts: boolean;
  showLoansDetails: boolean;
  loansDetailsTitle: string;
  lentAndBorrowed: { lentPaise: number; borrowedPaise: number };
  loading: boolean;
  groups: readonly LoanGroupView[];
  onBack: () => void;
  onNavigateToDetails: (direction: LoanDirection | 'settled') => void;
  onNavigateVault: () => void;
  onNavigateSettings: () => void;
  onAddLoan: (direction: Exclude<LoanDirection, 'settled'>) => void;
  onAddAmount: (loan: Loan) => void;
  onEditLoan: (loan: Loan) => void;
  onRecordRepayment: (loan: Loan) => void;
  onReopenLoan: (loan: Loan) => void;
  onToggleAdditionalHistory: (loanId: string) => void;
  onToggleRepaymentHistory: (loanId: string) => void;
  onDeleteRepayment: (repaymentId: string) => void;
  onDeleteLoan: (loan: Loan) => void;
}) {
  const renderCard = (card: LoanCardView, loanIndex: number) => {
    const { loan, direction } = card;
    return (
      <View key={loan.id} style={[styles.loanCard, loanIndex === 0 ? { borderTopWidth: 0 } : null]}>
        <View style={styles.rowBetween}>
          <View>
            <Text style={styles.rowTitle}>{loan.personName}</Text>
            {direction === 'settled' ? (
              <Text style={styles.smallMuted}>
                {loan.direction === 'lent' ? 'Loaned' : 'Borrowed'}
              </Text>
            ) : null}
            <Text style={styles.smallMuted}>
              Started {formatDisplayDate(loan.localDate)}
              {loan.dueDate ? ` · Due ${formatDisplayDate(loan.dueDate)}` : ''}
            </Text>
            {card.emiSchedule ? (
              <Text style={styles.smallMuted}>
                EMI{' '}
                {formatPaise(
                  Math.min(card.emiSchedule.amountPaise, card.outstandingPaise),
                  hideAmounts,
                )}{' '}
                · Monthly · Next {formatDisplayDate(card.emiSchedule.nextDueDate)}
              </Text>
            ) : null}
          </View>
          <Text
            style={[
              styles.statusTag,
              card.settled
                ? styles.settledTag
                : card.overdue
                  ? styles.overdueTag
                  : styles.activeTag,
            ]}
          >
            {card.settled ? 'Settled' : card.overdue ? 'Overdue' : 'Active'}
          </Text>
        </View>
        <View style={styles.rowBetween}>
          <View>
            <Text style={styles.smallMuted}>
              {card.settled ? 'Original amount' : 'Outstanding'}
            </Text>
            <MoneyAmount
              amountPaise={card.settled ? loan.principalPaise : card.outstandingPaise}
              hideAmounts={hideAmounts}
              align="start"
              style={styles.loanAmount}
            />
          </View>
          <View style={styles.loanActions}>
            <Button
              compact
              secondary
              label="+ Add Amount"
              onPress={() => onAddAmount(loan)}
              styles={styles}
              colors={colors}
            />
            <Button
              compact
              secondary
              label="Edit"
              onPress={() => onEditLoan(loan)}
              styles={styles}
              colors={colors}
            />
            {card.outstandingPaise > 0 && !loan.isSettled && (
              <Button
                small
                label="Repayment"
                onPress={() => onRecordRepayment(loan)}
                styles={styles}
                colors={colors}
              />
            )}
            {card.settled && (
              <Button
                small
                secondary
                label="Reopen"
                onPress={() => onReopenLoan(loan)}
                styles={styles}
                colors={colors}
              />
            )}
          </View>
        </View>
        {card.settled ? (
          <Text style={styles.smallMuted}>
            Settled amount: {formatPaise(card.settledAmountPaise, hideAmounts)}
          </Text>
        ) : null}
        {loan.notes ? <Text style={styles.smallMuted}>{loan.notes}</Text> : null}
        {card.emiSchedule ? (
          <Text style={styles.smallMuted}>
            Due-date notification: {card.emiSchedule.onDayNotification ? 'On' : 'Off'} · Advance
            reminder:{' '}
            {card.emiSchedule.advanceNotification
              ? `${card.emiSchedule.advanceDays} day${card.emiSchedule.advanceDays === 1 ? '' : 's'} before`
              : 'Off'}
          </Text>
        ) : null}
        {card.missedEntriesAmountPaise > 0 ? (
          <Text style={styles.smallMuted}>
            Consolidated missed EMI: {formatPaise(card.missedEntriesAmountPaise, hideAmounts)}{' '}
            across {card.missedInstalmentCount} instalments
          </Text>
        ) : null}
        {!showLoansDetails &&
        (card.repaymentHistoryCount > 0 || card.additionalHistoryCount > 0) ? (
          <Pressable
            style={styles.cancelButton}
            accessibilityRole="button"
            onPress={() => onNavigateToDetails(direction)}
          >
            <Text style={styles.cancelText}>View history</Text>
          </Pressable>
        ) : null}
        {showLoansDetails && card.additionalHistoryCount > 0 ? (
          <View style={styles.repaymentHistory}>
            <Text style={styles.formLabel}>
              {loan.direction === 'borrowed'
                ? 'Additional borrowed history'
                : 'Additional amount history'}
            </Text>
            {card.additionalHistory.map((transaction) => (
              <View key={transaction.id} style={styles.repaymentRow}>
                <View style={styles.transactionDescription}>
                  <Text style={styles.rowTitle}>{formatDisplayDate(transaction.localDate)}</Text>
                  <Text style={styles.smallMuted}>{transaction.note}</Text>
                </View>
                <MoneyAmount
                  amountPaise={transaction.amountPaise}
                  hideAmounts={hideAmounts}
                  style={styles.amount}
                />
              </View>
            ))}
            {card.additionalHistoryCount > 2 ? (
              <Pressable
                style={styles.cancelButton}
                onPress={() => onToggleAdditionalHistory(loan.id)}
                accessibilityRole="button"
              >
                <Text style={styles.cancelText}>
                  {card.additionalExpanded ? 'Show less' : 'See All'}
                </Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
        {showLoansDetails && card.repaymentHistoryCount > 0 ? (
          <View style={styles.repaymentHistory}>
            <Text style={styles.formLabel}>Repayment history</Text>
            {card.repaymentHistory.map((repayment) => (
              <View key={repayment.id} style={styles.repaymentRow}>
                <View style={styles.transactionDescription}>
                  <Text style={styles.rowTitle}>{formatDisplayDate(repayment.localDate)}</Text>
                  <Text style={styles.smallMuted}>{repayment.note}</Text>
                  <Text style={styles.smallMuted}>
                    Remaining balance: {formatPaise(repayment.remainingBalancePaise, hideAmounts)}
                  </Text>
                </View>
                <MoneyAmount
                  amountPaise={repayment.amountPaise}
                  hideAmounts={hideAmounts}
                  style={styles.amount}
                />
                <Pressable
                  style={styles.iconButton}
                  accessibilityLabel="Delete repayment"
                  onPress={() => onDeleteRepayment(repayment.id)}
                >
                  <MaterialCommunityIcons name="delete-outline" size={19} color={colors.danger} />
                </Pressable>
              </View>
            ))}
            {card.repaymentHistoryCount > 2 ? (
              <Pressable
                style={styles.cancelButton}
                onPress={() => onToggleRepaymentHistory(loan.id)}
                accessibilityRole="button"
              >
                <Text style={styles.cancelText}>
                  {card.historyExpanded ? 'Show less' : 'See All'}
                </Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
        <Pressable
          style={styles.loanDelete}
          onPress={() => onDeleteLoan(loan)}
          accessibilityRole="button"
        >
          <Text style={styles.smallMuted}>Delete loan</Text>
        </Pressable>
      </View>
    );
  };

  return (
    <View style={styles.flex}>
      {showLoansDetails ? (
        <View style={styles.transactionHeader}>
          <Pressable style={styles.headerIcon} onPress={onBack} accessibilityLabel="Back">
            <MaterialCommunityIcons name="arrow-left" size={22} color={colors.text} />
          </Pressable>
          <Text style={styles.pageTitle}>{loansDetailsTitle}</Text>
          <HeaderActions
            styles={styles}
            colors={colors}
            onOpenVault={onNavigateVault}
            onOpenSettings={onNavigateSettings}
          />
        </View>
      ) : null}
      <ScrollView contentContainerStyle={styles.content}>
        {!showLoansDetails ? (
          <>
            <View style={styles.header}>
              <View>
                <Text style={styles.eyebrow}>LENDING & BORROWING</Text>
                <Text style={styles.pageTitle}>Loans</Text>
              </View>
              <HeaderActions
                styles={styles}
                colors={colors}
                onOpenVault={onNavigateVault}
                onOpenSettings={onNavigateSettings}
              />
            </View>
            <View style={styles.metricGrid}>
              <MetricCard
                title="Money lent"
                amountPaise={lentAndBorrowed.lentPaise}
                hideAmounts={hideAmounts}
                icon="arrow-up-right"
                styles={styles}
              />
              <MetricCard
                title="Money borrowed"
                amountPaise={lentAndBorrowed.borrowedPaise}
                hideAmounts={hideAmounts}
                icon="arrow-down-left"
                styles={styles}
              />
            </View>
          </>
        ) : null}
        {loading ? (
          [0, 1].map((item) => (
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
          ))
        ) : (
          <>
            {groups.map((group) => {
              const addDirection =
                group.direction === 'lent' || group.direction === 'borrowed'
                  ? group.direction
                  : null;
              return (
                <Card key={group.direction} styles={styles} style={styles.loanSectionCard}>
                  <SectionHeading
                    title={group.title}
                    divider
                    compact
                    actionLabel={
                      !showLoansDetails && group.direction !== 'settled' && group.showSeeAll
                        ? 'See all'
                        : undefined
                    }
                    onAction={() => onNavigateToDetails(group.direction)}
                    onAdd={addDirection ? () => onAddLoan(addDirection) : undefined}
                    addAccessibilityLabel={
                      group.direction === 'lent'
                        ? 'Add Money Lent'
                        : group.direction === 'borrowed'
                          ? 'Add Money Borrowed'
                          : undefined
                    }
                    styles={styles}
                  />
                  {group.loans.length === 0 ? (
                    <EmptyState title={group.emptyTitle} body={group.emptyBody} />
                  ) : (
                    group.loans.map((card, loanIndex) => renderCard(card, loanIndex))
                  )}
                </Card>
              );
            })}
          </>
        )}
      </ScrollView>
    </View>
  );
}
