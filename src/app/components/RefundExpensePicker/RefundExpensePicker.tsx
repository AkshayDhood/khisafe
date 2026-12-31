import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { RefundableExpenseItem } from '../../../core/database/repositories/transactions';
import type { Palette } from '../../../shared/theme/makeStyles';
import { makeStyles } from '../../../shared/theme/makeStyles';
import { formatDisplayDate } from '../../../shared/utils/dates';
import { formatPaise } from '../../../shared/utils/format';

const PAGE_SIZE = 30;

export type RefundExpenseCache = {
  loaded: boolean;
  items: RefundableExpenseItem[];
  hasMore: boolean;
};

type Props = {
  selectedExpenseId: string;
  selectedExpense: RefundableExpenseItem | null;
  categoryNames: ReadonlyMap<string, string>;
  loadExpenses: (params: {
    search: string;
    offset: number;
    limit: number;
  }) => Promise<RefundableExpenseItem[]>;
  cacheRef: React.MutableRefObject<RefundExpenseCache>;
  onSelect: (expense: RefundableExpenseItem | null) => void;
  colors: Palette;
  styles: ReturnType<typeof makeStyles>;
};

export default function RefundExpensePicker({
  selectedExpenseId,
  selectedExpense,
  categoryNames,
  loadExpenses,
  cacheRef,
  onSelect,
  colors,
  styles,
}: Props) {
  const insets = useSafeAreaInsets();
  const [modalOpen, setModalOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [items, setItems] = useState<RefundableExpenseItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const requestSeqRef = useRef(0);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const fetchPage = useCallback(
    async (query: string, offset: number, append: boolean) => {
      const seq = ++requestSeqRef.current;
      if (append) {
        setLoadingMore(true);
      } else {
        setLoading(true);
        setError(null);
      }
      try {
        const batch = await loadExpenses({
          search: query,
          offset,
          limit: PAGE_SIZE,
        });
        if (seq !== requestSeqRef.current) return;
        const more = batch.length === PAGE_SIZE;
        setHasMore(more);
        setItems((prev) => {
          const next = append
            ? [...prev, ...batch.filter((b) => !prev.some((p) => p.id === b.id))]
            : batch;
          if (!query.trim()) {
            cacheRef.current = { loaded: true, items: next, hasMore: more };
          }
          return next;
        });
      } catch (cause) {
        if (seq !== requestSeqRef.current) return;
        setError(cause instanceof Error ? cause.message : 'Could not load refundable expenses');
      } finally {
        if (seq === requestSeqRef.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [cacheRef, loadExpenses],
  );

  useEffect(() => {
    if (cacheRef.current.loaded) {
      setItems(cacheRef.current.items);
      setHasMore(cacheRef.current.hasMore);
    } else {
      void fetchPage('', 0, false);
    }
  }, [cacheRef, fetchPage]);

  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, []);

  const closePicker = useCallback(() => {
    setModalOpen(false);
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    ++requestSeqRef.current;
    setLoading(false);
    setLoadingMore(false);
    setError(null);
    if (search !== '') {
      setSearch('');
      setItems(cacheRef.current.items);
      setHasMore(cacheRef.current.hasMore);
      if (!cacheRef.current.loaded) {
        void fetchPage('', 0, false);
      }
    }
  }, [cacheRef, fetchPage, search]);

  const handleSearchChange = (text: string) => {
    setSearch(text);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      void fetchPage(text, 0, false);
    }, 200);
  };

  const handleLoadMore = () => {
    if (loading || loadingMore || !hasMore) return;
    void fetchPage(search, items.length, true);
  };

  const resolvedSelected =
    selectedExpense ?? items.find((item) => item.id === selectedExpenseId) ?? null;

  const selectedTitle = resolvedSelected
    ? resolvedSelected.merchant?.trim() ||
      resolvedSelected.note?.trim() ||
      (resolvedSelected.categoryId ? categoryNames.get(resolvedSelected.categoryId) : null) ||
      'Original expense'
    : selectedExpenseId
      ? 'Original expense selected'
      : 'Optional · Tap to link an original expense';

  return (
    <View style={{ marginBottom: 8 }}>
      <View style={[styles.rowBetween, { gap: 8 }]}>
        <Pressable
          style={[
            styles.textInput,
            {
              flex: 1,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              marginBottom: 0,
            },
          ]}
          accessibilityRole="button"
          accessibilityLabel="Select original expense"
          onPress={() => setModalOpen(true)}
        >
          <View style={{ flex: 1, paddingRight: 8 }}>
            <Text
              numberOfLines={1}
              style={{
                color: selectedExpenseId ? colors.text : colors.muted,
                fontSize: 14,
                fontWeight: selectedExpenseId ? '600' : '400',
              }}
            >
              {selectedTitle}
            </Text>
            {resolvedSelected ? (
              <Text style={[styles.smallMuted, { marginTop: 2 }]} numberOfLines={1}>
                {`${resolvedSelected.categoryId ? (categoryNames.get(resolvedSelected.categoryId) ?? 'Expense') : 'Expense'} · ${formatDisplayDate(resolvedSelected.localDate)} · ${formatPaise(resolvedSelected.amountPaise)} (Remaining: ${formatPaise(resolvedSelected.remainingRefundablePaise)})`}
              </Text>
            ) : null}
          </View>
          <MaterialCommunityIcons name="chevron-down" size={20} color={colors.muted} />
        </Pressable>

        {selectedExpenseId ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Clear original expense"
            onPress={() => onSelect(null)}
            style={{ paddingHorizontal: 10, paddingVertical: 10 }}
          >
            <Text style={{ color: colors.accent, fontWeight: '700', fontSize: 13 }}>Clear</Text>
          </Pressable>
        ) : null}
      </View>

      <Modal visible={modalOpen} animationType="slide" transparent onRequestClose={closePicker}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.formSheet, { maxHeight: '85%', paddingBottom: insets.bottom }]}>
            <View style={styles.modalHandle} />
            <View style={styles.modalHeader}>
              <View style={styles.flex}>
                <Text style={styles.modalTitle}>Select original expense</Text>
                <Text style={styles.smallMuted}>
                  Optional · Link to cap refund and inherit category
                </Text>
              </View>
              <Pressable
                style={styles.iconButton}
                onPress={closePicker}
                accessibilityRole="button"
                accessibilityLabel="Close expense picker"
              >
                <MaterialCommunityIcons name="close" size={23} color={colors.muted} />
              </Pressable>
            </View>

            <View style={{ paddingHorizontal: 18, paddingBottom: 10 }}>
              <TextInput
                style={styles.textInput}
                placeholder="Search by merchant, note, or category"
                placeholderTextColor={colors.muted}
                value={search}
                onChangeText={handleSearchChange}
                accessibilityLabel="Search refundable expenses"
              />
            </View>

            {loading && items.length === 0 ? (
              <View style={{ paddingVertical: 32, alignItems: 'center' }}>
                <ActivityIndicator color={colors.accent} />
              </View>
            ) : error && items.length === 0 ? (
              <View style={{ paddingVertical: 24, alignItems: 'center', gap: 10 }}>
                <Text style={[styles.smallMuted, { color: colors.danger }]}>{error}</Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => void fetchPage(search, 0, false)}
                  style={{ padding: 8 }}
                >
                  <Text style={{ color: colors.accent, fontWeight: '700' }}>Retry</Text>
                </Pressable>
              </View>
            ) : (
              <FlatList
                data={items}
                keyExtractor={(item) => item.id}
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={{ paddingHorizontal: 18, paddingBottom: 16 }}
                onEndReached={handleLoadMore}
                onEndReachedThreshold={0.4}
                ListEmptyComponent={
                  <View style={{ paddingVertical: 28, alignItems: 'center' }}>
                    <Text style={styles.smallMuted}>No matching refundable expenses</Text>
                  </View>
                }
                ListFooterComponent={
                  loadingMore ? (
                    <View style={{ paddingVertical: 14, alignItems: 'center' }}>
                      <ActivityIndicator size="small" color={colors.accent} />
                    </View>
                  ) : undefined
                }
                renderItem={({ item }) => {
                  const categoryLabel =
                    (item.categoryId ? categoryNames.get(item.categoryId) : null) ?? 'Expense';
                  const title = item.merchant?.trim() || item.note?.trim() || categoryLabel;
                  const isSelected = item.id === selectedExpenseId;
                  const isPartial = item.refundedPaise > 0;
                  return (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => {
                        onSelect(item);
                        closePicker();
                      }}
                      style={[
                        styles.rowBetween,
                        {
                          paddingVertical: 12,
                          paddingHorizontal: 12,
                          borderBottomWidth: StyleSheet.hairlineWidth,
                          borderColor: colors.border,
                          backgroundColor: isSelected ? colors.accentSoft : 'transparent',
                          borderRadius: 12,
                        },
                      ]}
                    >
                      <View style={{ flex: 1, paddingRight: 10 }}>
                        <Text style={styles.rowTitle} numberOfLines={1}>
                          {title}
                        </Text>
                        <Text style={styles.smallMuted} numberOfLines={1}>
                          {`${categoryLabel} · ${formatDisplayDate(item.localDate)}`}
                          {isPartial ? ' · Partially refunded' : ''}
                        </Text>
                      </View>
                      <View style={{ alignItems: 'flex-end' }}>
                        <Text style={[styles.rowTitle, { fontSize: 14 }]}>
                          {formatPaise(item.amountPaise)}
                        </Text>
                        <Text style={styles.smallMuted}>
                          {`Remaining: ${formatPaise(item.remainingRefundablePaise)}`}
                        </Text>
                      </View>
                    </Pressable>
                  );
                }}
              />
            )}
          </View>
        </View>
      </Modal>
    </View>
  );
}
