import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Pressable, Text, View } from 'react-native';
import type { Account, Category, LedgerTransaction } from '../../shared/types/domain';
import type { Palette, makeStyles } from '../../shared/theme/makeStyles';
import EmptyState from '../../shared/components/EmptyState/EmptyState';
import MoneyAmount from '../../shared/components/MoneyAmount/MoneyAmount';
import { formatAccountTransactionDirection } from '../../features/home/services/accountOverview';
import {
  transactionAccountDisplay,
  transactionDisplaySign,
} from '../../features/transactions/utils/transactionFilters';
import { formatDisplayDate } from '../../shared/utils/dates';
import { formatPaise } from '../../shared/utils/format';
import { iconForCategory, labelForType } from '../../shared/presentation';

export function TransactionListView({
  items,
  compact = false,
  scopedAccountId,
  hideAmounts,
  accountMap,
  categoryMap,
  loanDirectionMap,
  styles,
  colors,
  onEdit,
  onDelete,
}: {
  items: LedgerTransaction[];
  compact?: boolean;
  scopedAccountId?: string;
  hideAmounts: boolean;
  accountMap: ReadonlyMap<string, Account>;
  categoryMap: ReadonlyMap<string, Category>;
  loanDirectionMap: ReadonlyMap<string, 'lent' | 'borrowed' | 'settled'>;
  styles: ReturnType<typeof makeStyles>;
  colors: Palette;
  onEdit: (item: LedgerTransaction) => void;
  onDelete: (item: LedgerTransaction) => void;
}) {
  return (
    <View>
      {items.length === 0 ? (
        <EmptyState title="No transactions yet" body="Your income and spending will appear here." />
      ) : (
        items.map((item) => {
          const category = item.categoryId ? categoryMap.get(item.categoryId) : undefined;
          const loanDirection = item.loanId ? loanDirectionMap.get(item.loanId) : undefined;
          const scopedDirection = scopedAccountId
            ? formatAccountTransactionDirection(item, scopedAccountId, accountMap)
            : { label: null };
          const sign =
            scopedDirection.signOverride ?? transactionDisplaySign(item.type, loanDirection);
          return (
            <Pressable
              key={item.id}
              accessibilityRole="button"
              accessibilityLabel={`${labelForType(item.type)}, ${formatPaise(item.amountPaise, hideAmounts)}. Tap to edit.`}
              style={({ pressed }) => [
                styles.transactionRow,
                compact && styles.compactRow,
                pressed && { opacity: 0.78 },
              ]}
              onPress={() => onEdit(item)}
            >
              <View
                style={[styles.categoryDot, { backgroundColor: category?.color ?? colors.accent }]}
              >
                <MaterialCommunityIcons
                  name={iconForCategory(category?.icon)}
                  size={18}
                  color="#FFFFFF"
                />
              </View>
              <View style={styles.transactionDescription}>
                <Text numberOfLines={1} style={styles.rowTitle}>
                  {scopedDirection.label ??
                    category?.name ??
                    item.merchant ??
                    labelForType(item.type)}
                </Text>
                <Text numberOfLines={1} style={styles.smallMuted}>
                  {formatDisplayDate(item.localDate)} ·{' '}
                  {transactionAccountDisplay(item, accountMap)}
                  {item.localTime ? ` · ${item.localTime}` : ''}
                  {item.merchant && item.merchant !== category?.name ? ` · ${item.merchant}` : ''}
                  {item.note ? ` · ${item.note}` : ''}
                </Text>
              </View>
              <MoneyAmount
                amountPaise={item.amountPaise}
                hideAmounts={hideAmounts}
                prefix={sign === '-' ? '−' : sign}
                style={[
                  styles.amount,
                  sign === '+' && styles.positive,
                  sign === '-' && styles.negative,
                ]}
              />
              {item.type !== 'loan_given' &&
                item.type !== 'loan_received' &&
                item.type !== 'loan_repayment' && (
                  <Pressable
                    style={styles.iconButton}
                    accessibilityRole="button"
                    accessibilityLabel="Delete transaction"
                    onPress={(event) => {
                      event.stopPropagation();
                      onDelete(item);
                    }}
                  >
                    <MaterialCommunityIcons name="delete-outline" size={18} color={colors.muted} />
                  </Pressable>
                )}
            </Pressable>
          );
        })
      )}
    </View>
  );
}
