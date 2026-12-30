import type { ReactNode } from 'react';
import { FlatList, Pressable, Text, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import type { Account, LedgerTransaction } from '../../shared/types/domain';
import type { Palette, makeStyles } from '../../shared/theme/makeStyles';
import Card from '../../shared/components/Card/Card';
import EmptyState from '../../shared/components/EmptyState/EmptyState';
import MoneyAmount from '../../shared/components/MoneyAmount/MoneyAmount';
import ProgressBar from '../../shared/components/Charts/ProgressBar';
import { formatAccountSubtitle } from '../../features/home/services/accountOverview';
import { formatPaise } from '../../shared/utils/format';

export function AccountDetailView({
  account,
  balancePaise,
  hideAmounts,
  paginatedTransactions,
  styles,
  colors,
  onGoBack,
  onAddTransaction,
  renderTransactionList,
}: {
  account: Account | undefined;
  balancePaise: number;
  hideAmounts: boolean;
  paginatedTransactions: {
    transactions: LedgerTransaction[];
    loading: boolean;
    hasMore: boolean;
    loadMore: () => Promise<void> | void;
  };
  styles: ReturnType<typeof makeStyles>;
  colors: Palette;
  onGoBack: () => void;
  onAddTransaction: () => void;
  renderTransactionList: (
    items: LedgerTransaction[],
    compact?: boolean,
    scopedAccountId?: string,
  ) => ReactNode;
}) {
  const isCreditCard = account?.type === 'credit_card';
  const displayBalance = isCreditCard ? Math.max(0, balancePaise) : balancePaise;

  return (
    <View style={styles.flex}>
      <View style={styles.transactionHeader}>
        <Pressable style={styles.headerIcon} onPress={onGoBack} accessibilityLabel="Back">
          <MaterialCommunityIcons name="arrow-left" size={22} color={colors.text} />
        </Pressable>
        <Text numberOfLines={1} style={styles.pageTitle}>
          {account?.name ?? 'Account Details'}
        </Text>
        <Pressable
          style={styles.headerIcon}
          onPress={onAddTransaction}
          accessibilityLabel="Add transaction"
        >
          <MaterialCommunityIcons name="plus" size={24} color={colors.accent} />
        </Pressable>
      </View>
      <FlatList
        data={paginatedTransactions.transactions}
        keyExtractor={(item) => item.id}
        contentContainerStyle={[styles.content, { paddingBottom: 32 }]}
        ListHeaderComponent={
          account ? (
            <Card styles={styles} style={{ gap: 12 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                <View
                  style={{
                    width: 44,
                    height: 44,
                    borderRadius: 14,
                    backgroundColor: colors.accentSoft,
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <MaterialCommunityIcons
                    name={
                      isCreditCard
                        ? 'credit-card-outline'
                        : account.type === 'cash'
                          ? 'wallet-outline'
                          : 'bank-outline'
                    }
                    size={22}
                    color={colors.accent}
                  />
                </View>
                <View style={styles.transactionDescription}>
                  <Text style={styles.sectionTitle} numberOfLines={1}>
                    {account.name}
                    {account.isArchived ? ' · Archived' : ''}
                  </Text>
                  <Text style={styles.smallMuted}>{formatAccountSubtitle(account)}</Text>
                </View>
              </View>
              <View
                style={{
                  borderTopWidth: 1,
                  borderTopColor: colors.border,
                  paddingTop: 12,
                  gap: 8,
                }}
              >
                <View style={styles.rowBetween}>
                  <Text style={styles.smallMuted}>
                    {isCreditCard ? 'Outstanding due' : 'Current balance'}
                  </Text>
                  <MoneyAmount
                    amountPaise={displayBalance}
                    hideAmounts={hideAmounts}
                    style={[styles.pageTitle, { fontSize: 22 }]}
                  />
                </View>
                {isCreditCard && (account.creditLimitPaise ?? 0) > 0
                  ? (() => {
                      const limit = account.creditLimitPaise!;
                      const available = Math.max(0, limit - displayBalance);
                      const ratio = displayBalance / limit;
                      return (
                        <View style={{ gap: 6, marginTop: 2 }}>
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
                            height={6}
                          />
                          <View style={styles.rowBetween}>
                            <Text style={styles.smallMuted}>
                              {Math.round(ratio * 100)}% used of {formatPaise(limit, hideAmounts)}
                            </Text>
                            <Text style={styles.smallMuted}>
                              Avail {formatPaise(available, hideAmounts)}
                            </Text>
                          </View>
                        </View>
                      );
                    })()
                  : null}
              </View>
            </Card>
          ) : (
            <EmptyState title="Account not found" body="This account is no longer available." />
          )
        }
        renderItem={({ item }) => (
          <Card styles={styles}>{renderTransactionList([item], false, account?.id)}</Card>
        )}
        ListEmptyComponent={
          paginatedTransactions.loading ? (
            <Card styles={styles}>
              <Text style={styles.muted}>Loading account history...</Text>
            </Card>
          ) : account ? (
            <Card styles={styles}>
              <EmptyState
                title="No transactions yet"
                body="Transactions involving this account will appear here."
              />
            </Card>
          ) : undefined
        }
        onEndReached={() => {
          if (paginatedTransactions.hasMore && !paginatedTransactions.loading) {
            void paginatedTransactions.loadMore();
          }
        }}
        onEndReachedThreshold={0.4}
      />
    </View>
  );
}
