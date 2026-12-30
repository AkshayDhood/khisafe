import { MaterialCommunityIcons } from '@expo/vector-icons';
import type { ReactElement } from 'react';
import { FlatList, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import CalendarDateField from '../../../app/components/CalendarDateField/CalendarDateField';
import Chip from '../../../shared/components/Chip/Chip';
import type { Palette, makeStyles } from '../../../shared/theme/makeStyles';
import type { Category, LedgerTransaction } from '../../../shared/types/domain';
import type { TransactionKindFilter } from '../utils/transactionFilters';
import { addDays, formatDisplayDate } from '../../../shared/utils/dates';

export type TransactionAccountFilterOption = {
  id: string;
  name: string;
};

export function TransactionScreenView({
  styles,
  colors,
  onBack,
  onAdd,
  search,
  onSearchChange,
  minimumAmount,
  onMinimumAmountChange,
  maximumAmount,
  onMaximumAmountChange,
  transactionTypeFilter,
  onSelectType,
  transactionAccountFilter,
  onSelectAccount,
  accountFilterOptions,
  transactionCategoryFilter,
  onSelectCategory,
  categories,
  transactionStart,
  onTransactionStartChange,
  transactionEnd,
  onTransactionEndChange,
  activeTransactions,
  paginatedLoading,
  paginatedHasMore,
  onLoadMore,
  currentDate,
  renderTransactionList,
}: {
  styles: ReturnType<typeof makeStyles>;
  colors: Palette;
  onBack: () => void;
  onAdd: () => void;
  search: string;
  onSearchChange: (value: string) => void;
  minimumAmount: string;
  onMinimumAmountChange: (value: string) => void;
  maximumAmount: string;
  onMaximumAmountChange: (value: string) => void;
  transactionTypeFilter: TransactionKindFilter;
  onSelectType: (kind: TransactionKindFilter) => void;
  transactionAccountFilter: string;
  onSelectAccount: (accountId: string) => void;
  accountFilterOptions: readonly TransactionAccountFilterOption[];
  transactionCategoryFilter: string;
  onSelectCategory: (categoryId: string) => void;
  categories: readonly Category[];
  transactionStart: string;
  onTransactionStartChange: (value: string) => void;
  transactionEnd: string;
  onTransactionEndChange: (value: string) => void;
  activeTransactions: LedgerTransaction[];
  paginatedLoading: boolean;
  paginatedHasMore: boolean;
  onLoadMore: () => void;
  currentDate: string;
  renderTransactionList: (items: LedgerTransaction[]) => ReactElement;
}) {
  return (
    <View style={styles.flex}>
      <View style={styles.transactionHeader}>
        <Pressable style={styles.headerIcon} onPress={onBack} accessibilityLabel="Back">
          <MaterialCommunityIcons name="arrow-left" size={22} color={colors.text} />
        </Pressable>
        <Text style={styles.pageTitle}>Transactions</Text>
        <Pressable style={styles.headerIcon} onPress={onAdd} accessibilityLabel="Add transaction">
          <MaterialCommunityIcons name="plus" size={24} color={colors.accent} />
        </Pressable>
      </View>
      <View style={styles.transactionFilters}>
        <View style={{ position: 'relative', justifyContent: 'center' }}>
          <TextInput
            style={[styles.searchInput, { paddingRight: search ? 42 : 14 }]}
            value={search}
            onChangeText={onSearchChange}
            placeholder="Search notes, merchants, categories, accounts"
            placeholderTextColor={colors.muted}
            accessibilityLabel="Search transactions"
          />
          {search ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Clear transaction search"
              onPress={() => onSearchChange('')}
              style={{
                position: 'absolute',
                right: 6,
                width: 34,
                height: 34,
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <MaterialCommunityIcons name="close-circle" size={18} color={colors.muted} />
            </Pressable>
          ) : null}
        </View>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.filterRow}
        >
          <Chip
            label="All"
            selected={transactionTypeFilter === 'all'}
            onPress={() => onSelectType('all')}
            styles={styles}
          />
          <Chip
            label="Expense"
            selected={transactionTypeFilter === 'expense'}
            onPress={() => onSelectType('expense')}
            styles={styles}
          />
          <Chip
            label="Income"
            selected={transactionTypeFilter === 'income'}
            onPress={() => onSelectType('income')}
            styles={styles}
          />
          <Chip
            label="Loans"
            selected={transactionTypeFilter === 'loans'}
            onPress={() => onSelectType('loans')}
            styles={styles}
          />
          <Chip
            label="Credit card dues"
            selected={transactionTypeFilter === 'credit_card_dues'}
            onPress={() => onSelectType('credit_card_dues')}
            styles={styles}
          />
        </ScrollView>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.filterRow}
        >
          <Chip
            label="All accounts"
            selected={transactionAccountFilter === 'all'}
            onPress={() => onSelectAccount('all')}
            styles={styles}
          />
          {accountFilterOptions.map((account) => (
            <Chip
              key={account.id}
              label={account.name}
              selected={transactionAccountFilter === account.id}
              onPress={() => onSelectAccount(account.id)}
              styles={styles}
            />
          ))}
        </ScrollView>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.filterRow}
        >
          <Chip
            label="Any category"
            selected={transactionCategoryFilter === 'all'}
            onPress={() => onSelectCategory('all')}
            styles={styles}
          />
          {categories.map((category) => (
            <Chip
              key={category.id}
              label={category.name}
              selected={transactionCategoryFilter === category.id}
              onPress={() => onSelectCategory(category.id)}
              styles={styles}
            />
          ))}
        </ScrollView>
        <View style={styles.amountFilterRow}>
          <TextInput
            style={[styles.searchInput, styles.amountFilterInput]}
            value={minimumAmount}
            onChangeText={onMinimumAmountChange}
            placeholder="Min ₹"
            placeholderTextColor={colors.muted}
            keyboardType="decimal-pad"
            accessibilityLabel="Minimum transaction amount"
          />
          <TextInput
            style={[styles.searchInput, styles.amountFilterInput]}
            value={maximumAmount}
            onChangeText={onMaximumAmountChange}
            placeholder="Max ₹"
            placeholderTextColor={colors.muted}
            keyboardType="decimal-pad"
            accessibilityLabel="Maximum transaction amount"
          />
        </View>
        <View style={styles.dateFilterRow}>
          <CalendarDateField
            value={transactionStart}
            onChange={onTransactionStartChange}
            label="From"
            allowClear={false}
            colors={colors}
            styles={styles}
          />
          <CalendarDateField
            value={transactionEnd}
            onChange={onTransactionEndChange}
            label="To"
            allowClear={false}
            colors={colors}
            styles={styles}
          />
        </View>
      </View>
      <FlatList
        data={activeTransactions}
        keyExtractor={(item) => item.id}
        renderItem={({ item, index }) => {
          const showDateHeader =
            index === 0 || activeTransactions[index - 1]?.localDate !== item.localDate;
          return (
            <View>
              {showDateHeader ? (
                <View style={styles.dateSeparator}>
                  <Text style={styles.dateSeparatorText}>
                    {item.localDate === currentDate
                      ? 'Today'
                      : item.localDate === addDays(currentDate, -1)
                        ? 'Yesterday'
                        : formatDisplayDate(item.localDate)}
                  </Text>
                </View>
              ) : null}
              {renderTransactionList([item])}
            </View>
          );
        }}
        ListEmptyComponent={
          paginatedLoading ? (
            <View style={{ paddingTop: 12 }}>
              <View style={[styles.card, { padding: 24, alignItems: 'center', gap: 10 }]}>
                <Text style={styles.muted}>Loading transactions…</Text>
              </View>
            </View>
          ) : (
            renderTransactionList([])
          )
        }
        contentContainerStyle={styles.transactionResults}
        initialNumToRender={15}
        maxToRenderPerBatch={10}
        windowSize={7}
        removeClippedSubviews={false}
        onEndReached={() => {
          if (paginatedHasMore && !paginatedLoading) onLoadMore();
        }}
        onEndReachedThreshold={0.5}
      />
    </View>
  );
}
