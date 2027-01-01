import { useMemo, useState } from 'react';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Card from '../../../shared/components/Card/Card';
import HeaderActions from '../../../shared/components/HeaderActions/HeaderActions';
import StickyScreenHeader from '../../../shared/components/StickyScreenHeader/StickyScreenHeader';
import type { Palette, makeStyles } from '../../../shared/theme/makeStyles';
import type { Loan, LoanDirection, LoanEmiSchedule } from '../../../shared/types/domain';
import { formatPaise } from '../../../shared/utils/format';
import type { LoanPortfolioSummary, LoanStatus } from '../services/loanPresentation';
import { LoanActionSheet, type LoanSheetAction } from './LoanActionSheet';
import { LoanCard } from './LoanCard';
import { LoanSummaryCard } from './LoanSummaryCard';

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
  nextEmiDueDate?: string | null;
  latestActivityMs?: number;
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

function resolveCardStatus(card: LoanCardView): LoanStatus {
  if (card.settled) return 'settled';
  if (card.overdue) return 'overdue';
  return 'active';
}

function toTimestampMs(value: string | null | undefined): number {
  if (!value?.trim()) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function sortCardsByActivity(cards: readonly LoanCardView[]): LoanCardView[] {
  return [...cards].sort((left, right) => {
    const leftMs =
      left.latestActivityMs ??
      Math.max(toTimestampMs(left.loan.createdAt), toTimestampMs(left.loan.updatedAt));
    const rightMs =
      right.latestActivityMs ??
      Math.max(toTimestampMs(right.loan.createdAt), toTimestampMs(right.loan.updatedAt));
    const diff = rightMs - leftMs;
    if (diff !== 0) return diff;
    if (right.loan.localDate !== left.loan.localDate) {
      return right.loan.localDate.localeCompare(left.loan.localDate);
    }
    const createdDiff = toTimestampMs(right.loan.createdAt) - toTimestampMs(left.loan.createdAt);
    if (createdDiff !== 0) return createdDiff;
    return left.loan.id.localeCompare(right.loan.id);
  });
}

export function LoanPresentationView({
  styles,
  colors,
  hideAmounts,
  showLoansDetails,
  loansDetailsTitle,
  initialSegment = 'lent',
  lentAndBorrowed,
  portfolioSummary,
  loading,
  groups,
  onBack,
  onNavigateToDetails,
  onOpenLoanDetail,
  onNavigateVault,
  onNavigateSettings,
  onAddLoan,
  onAddAmount,
  onEditLoan,
  onRecordRepayment,
  onReopenLoan,
  onToggleAdditionalHistory: _onToggleAdditionalHistory,
  onToggleRepaymentHistory: _onToggleRepaymentHistory,
  onDeleteRepayment: _onDeleteRepayment,
  onDeleteLoan: _onDeleteLoan,
}: {
  styles: ReturnType<typeof makeStyles>;
  colors: Palette;
  hideAmounts: boolean;
  showLoansDetails: boolean;
  loansDetailsTitle: string;
  initialSegment?: 'borrowed' | 'lent';
  lentAndBorrowed: { lentPaise: number; borrowedPaise: number };
  portfolioSummary?: LoanPortfolioSummary;
  loading: boolean;
  groups: readonly LoanGroupView[];
  onBack: () => void;
  onNavigateToDetails: (direction: LoanDirection | 'settled') => void;
  onOpenLoanDetail?: (loanId: string) => void;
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
  const [segment, setSegment] = useState<'borrowed' | 'lent'>(initialSegment);
  const [menuCard, setMenuCard] = useState<LoanCardView | null>(null);
  const [addSheetOpen, setAddSheetOpen] = useState(false);
  const [showSettled, setShowSettled] = useState(false);

  const allCards = useMemo(() => {
    const map = new Map<string, LoanCardView>();
    for (const group of groups) {
      for (const card of group.loans) {
        if (!map.has(card.loan.id)) map.set(card.loan.id, card);
      }
    }
    return [...map.values()];
  }, [groups]);

  const borrowedActiveCards = useMemo(
    () =>
      sortCardsByActivity(
        allCards.filter((card) => card.loan.direction === 'borrowed' && !card.settled),
      ),
    [allCards],
  );
  const borrowedSettledCards = useMemo(
    () =>
      sortCardsByActivity(
        allCards.filter((card) => card.loan.direction === 'borrowed' && card.settled),
      ),
    [allCards],
  );
  const lentActiveCards = useMemo(
    () =>
      sortCardsByActivity(
        allCards.filter((card) => card.loan.direction === 'lent' && !card.settled),
      ),
    [allCards],
  );
  const lentSettledCards = useMemo(
    () =>
      sortCardsByActivity(
        allCards.filter((card) => card.loan.direction === 'lent' && card.settled),
      ),
    [allCards],
  );

  const summary: LoanPortfolioSummary = useMemo(() => {
    if (portfolioSummary) return portfolioSummary;
    const sumPrincipal = (cards: readonly LoanCardView[]) =>
      cards.reduce((sum, card) => sum + card.loan.principalPaise, 0);
    const borrowedAll = [...borrowedActiveCards, ...borrowedSettledCards];
    const lentAll = [...lentActiveCards, ...lentSettledCards];
    return {
      totalBorrowedPrincipalPaise: sumPrincipal(borrowedAll),
      totalLentPrincipalPaise: sumPrincipal(lentAll),
      borrowedOutstandingPaise: lentAndBorrowed.borrowedPaise,
      lentOutstandingPaise: lentAndBorrowed.lentPaise,
      borrowedCount: borrowedAll.length,
      lentCount: lentAll.length,
      activeBorrowedCount: borrowedActiveCards.length,
      activeLentCount: lentActiveCards.length,
      overdueBorrowedCount: borrowedActiveCards.filter((c) => c.overdue).length,
      overdueLentCount: lentActiveCards.filter((c) => c.overdue).length,
    };
  }, [
    portfolioSummary,
    borrowedActiveCards,
    borrowedSettledCards,
    lentActiveCards,
    lentSettledCards,
    lentAndBorrowed,
  ]);

  const handleOpenCard = (card: LoanCardView) => {
    if (onOpenLoanDetail) {
      onOpenLoanDetail(card.loan.id);
    } else {
      onNavigateToDetails(card.direction);
    }
  };

  const renderLoanCard = (card: LoanCardView) => (
    <LoanCard
      key={card.loan.id}
      loan={card.loan}
      outstandingPaise={card.outstandingPaise}
      repaidPaise={card.settledAmountPaise}
      status={resolveCardStatus(card)}
      emiSchedule={card.emiSchedule}
      nextEmiDueDate={card.nextEmiDueDate ?? card.emiSchedule?.nextDueDate ?? null}
      hideAmounts={hideAmounts}
      colors={colors}
      onPress={() => handleOpenCard(card)}
      onOpenMenu={() => setMenuCard(card)}
    />
  );

  const addLoanActions: LoanSheetAction[] = [
    {
      key: 'add-lent',
      label: 'Lent Loan',
      subtitle: 'Money lent to someone.',
      icon: 'account-arrow-right-outline',
      onPress: () => onAddLoan('lent'),
    },
    {
      key: 'add-borrowed',
      label: 'Borrowed Loan',
      subtitle: 'Money borrowed from a bank, institution or person.',
      icon: 'bank-outline',
      onPress: () => onAddLoan('borrowed'),
    },
  ];

  const menuActions: LoanSheetAction[] = menuCard
    ? [
        {
          key: 'details',
          label: 'View details',
          subtitle: 'Balance breakdown, EMI schedule, history & timeline',
          icon: 'file-document-outline',
          onPress: () => handleOpenCard(menuCard),
        },
        ...(!menuCard.settled && menuCard.outstandingPaise > 0
          ? [
              {
                key: 'repayment',
                label: 'Record repayment',
                subtitle:
                  menuCard.loan.direction === 'borrowed'
                    ? 'Record money you paid back'
                    : 'Record money received back',
                icon: 'cash-check' as const,
                onPress: () => onRecordRepayment(menuCard.loan),
              },
            ]
          : []),
        {
          key: 'add-amount',
          label: 'Add amount',
          subtitle: 'Increase principal with a dedicated loan activity',
          icon: 'plus-circle-outline',
          onPress: () => onAddAmount(menuCard.loan),
        },
        {
          key: 'edit',
          label: 'Edit loan',
          subtitle: 'Update name, dates, notes, or EMI schedule',
          icon: 'pencil-outline',
          onPress: () => onEditLoan(menuCard.loan),
        },
        ...(menuCard.settled
          ? [
              {
                key: 'reopen',
                label: 'Reopen loan',
                subtitle: 'Move back to active loans',
                icon: 'restore' as const,
                onPress: () => onReopenLoan(menuCard.loan),
              },
            ]
          : []),
      ]
    : [];

  const renderEmpty = (kind: 'borrowed' | 'lent') => {
    const isBorrowed = kind === 'borrowed';
    return (
      <View
        style={[
          dashboardStyles.emptyCard,
          { backgroundColor: colors.surface, borderColor: colors.border },
        ]}
      >
        <View style={[dashboardStyles.emptyIconWrap, { backgroundColor: colors.surfaceAlt }]}>
          <MaterialCommunityIcons
            name={isBorrowed ? 'hand-coin-outline' : 'account-cash-outline'}
            size={30}
            color={colors.accent}
          />
        </View>
        <Text style={[dashboardStyles.emptyTitle, { color: colors.text }]}>
          {isBorrowed ? 'No borrowed loans yet' : 'No lent loans yet'}
        </Text>
        <Text style={[dashboardStyles.emptyBody, { color: colors.muted }]}>
          {isBorrowed
            ? 'Track money you owe to people, banks, or institutions with repayments and EMIs.'
            : 'Track money others owe you and stay on top of repayments and due dates.'}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Create ${isBorrowed ? 'borrowed' : 'lent'} loan`}
          onPress={() => onAddLoan(kind)}
          style={({ pressed }) => [
            dashboardStyles.emptyCta,
            { backgroundColor: colors.accentFill },
            pressed && { opacity: 0.88 },
          ]}
        >
          <MaterialCommunityIcons name="plus" size={18} color={colors.onAccent} />
          <Text style={[dashboardStyles.emptyCtaText, { color: colors.onAccent }]}>
            Create Loan
          </Text>
        </Pressable>
      </View>
    );
  };

  // Filtered preset mode (e.g., opened from HomeScreen "Money lent" / "Money borrowed")
  if (showLoansDetails) {
    const presetGroup = groups[0];
    const presetCards = presetGroup?.loans ?? [];
    const presetDirection =
      presetGroup?.direction === 'lent' || presetGroup?.direction === 'borrowed'
        ? presetGroup.direction
        : null;

    return (
      <View style={styles.flex}>
        <View style={dashboardStyles.detailsHeader}>
          <Pressable
            style={styles.headerIcon}
            onPress={onBack}
            accessibilityRole="button"
            accessibilityLabel="Back"
          >
            <MaterialCommunityIcons name="arrow-left" size={22} color={colors.text} />
          </Pressable>
          <Text style={[dashboardStyles.detailsTitle, { color: colors.text }]} numberOfLines={1}>
            {loansDetailsTitle}
          </Text>
          {presetDirection ? (
            <Pressable
              style={styles.headerIcon}
              onPress={() => setAddSheetOpen(true)}
              accessibilityRole="button"
              accessibilityLabel="Add new loan"
            >
              <MaterialCommunityIcons name="plus" size={22} color={colors.accent} />
            </Pressable>
          ) : (
            <HeaderActions
              styles={styles}
              colors={colors}
              onOpenVault={onNavigateVault}
              onOpenSettings={onNavigateSettings}
            />
          )}
        </View>
        <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
          {loading ? (
            [0, 1].map((item) => (
              <Card key={item} styles={styles}>
                <View
                  style={{
                    backgroundColor: colors.surfaceAlt,
                    borderRadius: 6,
                    width: '68%',
                    height: 16,
                  }}
                />
                <View
                  style={{
                    backgroundColor: colors.surfaceAlt,
                    borderRadius: 6,
                    width: '42%',
                    height: 12,
                    marginTop: 10,
                  }}
                />
              </Card>
            ))
          ) : presetCards.length === 0 ? (
            presetDirection ? (
              renderEmpty(presetDirection)
            ) : (
              <View
                style={[
                  dashboardStyles.emptyCard,
                  { backgroundColor: colors.surface, borderColor: colors.border },
                ]}
              >
                <View
                  style={[dashboardStyles.emptyIconWrap, { backgroundColor: colors.surfaceAlt }]}
                >
                  <MaterialCommunityIcons
                    name="check-circle-outline"
                    size={28}
                    color={colors.positive}
                  />
                </View>
                <Text style={[dashboardStyles.emptyTitle, { color: colors.text }]}>
                  {presetGroup?.emptyTitle ?? 'No settled loans'}
                </Text>
                <Text style={[dashboardStyles.emptyBody, { color: colors.muted }]}>
                  {presetGroup?.emptyBody ?? 'Fully repaid loans will appear here.'}
                </Text>
              </View>
            )
          ) : (
            <View style={dashboardStyles.cardsStack}>
              {sortCardsByActivity(presetCards).map(renderLoanCard)}
            </View>
          )}
        </ScrollView>

        <LoanActionSheet
          visible={addSheetOpen}
          title="New Loan"
          subtitle="Choose the type of loan to create."
          actions={addLoanActions}
          colors={colors}
          onClose={() => setAddSheetOpen(false)}
        />

        <LoanActionSheet
          visible={menuCard !== null}
          title={menuCard?.loan.personName ?? ''}
          subtitle={
            menuCard
              ? `${menuCard.loan.direction === 'borrowed' ? 'Borrowed' : 'Lent'} · ${formatPaise(menuCard.outstandingPaise, hideAmounts)} outstanding`
              : undefined
          }
          actions={menuActions}
          colors={colors}
          onClose={() => setMenuCard(null)}
        />
      </View>
    );
  }

  const activeList = segment === 'borrowed' ? borrowedActiveCards : lentActiveCards;
  const settledList = segment === 'borrowed' ? borrowedSettledCards : lentSettledCards;
  const segmentHasAny = activeList.length > 0 || settledList.length > 0;

  return (
    <View style={styles.flex}>
      <StickyScreenHeader>
        {/* A. Header (matches Home & Reports) */}
        <View style={styles.header}>
          <View>
            <Text style={styles.eyebrow}>LENDING & BORROWING</Text>
            <Text style={styles.pageTitle}>Loans</Text>
          </View>
          <View style={dashboardStyles.headerActions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Add new loan"
              hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
              onPress={() => setAddSheetOpen(true)}
              style={({ pressed }) => [styles.headerIcon, pressed && { opacity: 0.72 }]}
            >
              <MaterialCommunityIcons name="plus" size={22} color={colors.text} />
            </Pressable>
            <HeaderActions
              styles={styles}
              colors={colors}
              onOpenVault={onNavigateVault}
              onOpenSettings={onNavigateSettings}
            />
          </View>
        </View>
      </StickyScreenHeader>
      <ScrollView
        contentContainerStyle={[styles.content, { paddingTop: 4 }]}
        showsVerticalScrollIndicator={false}
      >
        {/* B. Overall Loan Summary */}
        <LoanSummaryCard summary={summary} hideAmounts={hideAmounts} colors={colors} />

        {/* C. Segmented Control: Lent (left) | Borrowed (right) */}
        <View
          style={[
            dashboardStyles.segmentTrack,
            { backgroundColor: colors.surfaceAlt, borderColor: colors.border },
          ]}
        >
          {(['lent', 'borrowed'] as const).map((option) => {
            const selected = segment === option;
            const count =
              option === 'borrowed'
                ? borrowedActiveCards.length + borrowedSettledCards.length
                : lentActiveCards.length + lentSettledCards.length;
            return (
              <Pressable
                key={option}
                accessibilityRole="tab"
                accessibilityState={{ selected }}
                accessibilityLabel={option === 'borrowed' ? 'Borrowed loans' : 'Lent loans'}
                onPress={() => {
                  setSegment(option);
                  setShowSettled(false);
                }}
                style={[
                  dashboardStyles.segmentPill,
                  selected && {
                    backgroundColor: colors.surface,
                    borderColor: colors.border,
                    borderWidth: 1,
                  },
                ]}
              >
                <Text
                  style={[
                    dashboardStyles.segmentLabel,
                    { color: selected ? colors.text : colors.muted },
                  ]}
                >
                  {option === 'borrowed' ? 'Borrowed' : 'Lent'}
                </Text>
                {count > 0 ? (
                  <View
                    style={[
                      dashboardStyles.segmentCount,
                      {
                        backgroundColor: selected ? colors.accentSoft : colors.surface,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        dashboardStyles.segmentCountText,
                        { color: selected ? colors.accent : colors.muted },
                      ]}
                    >
                      {count}
                    </Text>
                  </View>
                ) : null}
              </Pressable>
            );
          })}
        </View>

        {/* Loan Cards / Empty / Loading */}
        {loading ? (
          <View style={dashboardStyles.cardsStack}>
            {[0, 1].map((item) => (
              <View
                key={item}
                style={[
                  dashboardStyles.skeletonCard,
                  { backgroundColor: colors.surface, borderColor: colors.border },
                ]}
              >
                <View
                  style={{
                    backgroundColor: colors.surfaceAlt,
                    borderRadius: 6,
                    width: '60%',
                    height: 16,
                  }}
                />
                <View
                  style={{
                    backgroundColor: colors.surfaceAlt,
                    borderRadius: 6,
                    width: '40%',
                    height: 24,
                    marginTop: 12,
                  }}
                />
                <View
                  style={{
                    backgroundColor: colors.surfaceAlt,
                    borderRadius: 4,
                    width: '100%',
                    height: 6,
                    marginTop: 12,
                  }}
                />
              </View>
            ))}
          </View>
        ) : !segmentHasAny ? (
          renderEmpty(segment)
        ) : (
          <View style={dashboardStyles.cardsStack}>
            {activeList.length > 0 ? (
              activeList.map(renderLoanCard)
            ) : (
              <View
                style={[dashboardStyles.allSettledBanner, { backgroundColor: colors.positiveSoft }]}
              >
                <MaterialCommunityIcons
                  name="check-circle-outline"
                  size={18}
                  color={colors.positive}
                />
                <Text style={[dashboardStyles.allSettledText, { color: colors.positive }]}>
                  All {segment} loans are settled.
                </Text>
              </View>
            )}

            {settledList.length > 0 ? (
              <View style={dashboardStyles.settledSection}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${showSettled ? 'Hide' : 'Show'} settled ${segment} loans`}
                  onPress={() => setShowSettled((current) => !current)}
                  style={[
                    dashboardStyles.settledToggle,
                    { backgroundColor: colors.surfaceAlt, borderColor: colors.border },
                  ]}
                >
                  <Text style={[dashboardStyles.settledToggleText, { color: colors.text }]}>
                    Settled ({settledList.length})
                  </Text>
                  <MaterialCommunityIcons
                    name={showSettled ? 'chevron-up' : 'chevron-down'}
                    size={18}
                    color={colors.muted}
                  />
                </Pressable>
                {showSettled ? (
                  <View style={dashboardStyles.cardsStack}>{settledList.map(renderLoanCard)}</View>
                ) : null}
              </View>
            ) : null}
          </View>
        )}
      </ScrollView>

      <LoanActionSheet
        visible={addSheetOpen}
        title="New Loan"
        subtitle="Choose the type of loan to create."
        actions={addLoanActions}
        colors={colors}
        onClose={() => setAddSheetOpen(false)}
      />

      <LoanActionSheet
        visible={menuCard !== null}
        title={menuCard?.loan.personName ?? ''}
        subtitle={
          menuCard
            ? `${menuCard.loan.direction === 'borrowed' ? 'Borrowed' : 'Lent'} · ${formatPaise(menuCard.outstandingPaise, hideAmounts)} outstanding`
            : undefined
        }
        actions={menuActions}
        colors={colors}
        onClose={() => setMenuCard(null)}
      />
    </View>
  );
}

const dashboardStyles = StyleSheet.create({
  scrollContent: {
    paddingHorizontal: 18,
    paddingTop: 14,
    paddingBottom: 30,
    gap: 14,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  headerTextBlock: {
    flex: 1,
    gap: 2,
  },
  subtitle: {
    fontSize: 13,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  addButton: {
    width: 40,
    height: 40,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  detailsHeader: {
    minHeight: 62,
    paddingHorizontal: 18,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  detailsTitle: {
    flex: 1,
    textAlign: 'center',
    fontSize: 20,
    fontWeight: '800',
    letterSpacing: -0.3,
  },
  segmentTrack: {
    flexDirection: 'row',
    padding: 4,
    borderRadius: 14,
    borderWidth: 1,
    gap: 4,
  },
  segmentPill: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    paddingVertical: 10,
    borderRadius: 10,
  },
  segmentLabel: {
    fontSize: 14,
    fontWeight: '700',
  },
  segmentCount: {
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 6,
  },
  segmentCountText: {
    fontSize: 11,
    fontWeight: '800',
  },
  cardsStack: {
    gap: 12,
  },
  emptyCard: {
    borderRadius: 20,
    borderWidth: 1,
    paddingVertical: 30,
    paddingHorizontal: 22,
    alignItems: 'center',
    gap: 10,
  },
  emptyIconWrap: {
    width: 60,
    height: 60,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  emptyTitle: {
    fontSize: 18,
    fontWeight: '800',
    textAlign: 'center',
  },
  emptyBody: {
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 19,
  },
  emptyCta: {
    marginTop: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 18,
    paddingVertical: 11,
    borderRadius: 13,
  },
  emptyCtaText: {
    fontSize: 14,
    fontWeight: '800',
  },
  skeletonCard: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 16,
  },
  allSettledBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 13,
  },
  allSettledText: {
    fontSize: 13,
    fontWeight: '700',
  },
  settledSection: {
    gap: 10,
    marginTop: 2,
  },
  settledToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: 12,
    borderWidth: 1,
  },
  settledToggleText: {
    fontSize: 13,
    fontWeight: '700',
  },
});
