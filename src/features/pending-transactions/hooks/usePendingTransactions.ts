import { useCallback, useEffect, useRef, useState } from 'react';
import { getDatabase } from '../../../core/database/connection/expoClient';
import { onDataChanged } from '../../../core/database/initialization/notify';
import { listPendingTransactions } from '../../../core/database/repositories/smsReview';
import type { PendingTransaction } from '../../../shared/types/domain';
import { useFinanceDataStore } from '../../../providers/FinanceDataContext';

export function usePendingTransactions(enabled: boolean) {
  const store = useFinanceDataStore();
  const [pendingTransactions, setPendingTransactions] = useState<PendingTransaction[]>(
    () => store?.pendingTransactionsData?.pendingTransactions ?? [],
  );
  const [loading, setLoading] = useState(
    () => (store ? store.pendingTransactionsData === null : true),
  );
  const versionRef = useRef(0);
  const staleRef = useRef(
    store?.pendingTransactionsData === null || Boolean(store?.pendingTransactionsStale),
  );
  const loadedRef = useRef(Boolean(store?.pendingTransactionsData));

  useEffect(() => {
    if (!store) return;
    return store.subscribe('pending', () => {
      if (!store.pendingTransactionsData) {
        loadedRef.current = false;
        staleRef.current = true;
        setPendingTransactions([]);
      } else {
        loadedRef.current = true;
        staleRef.current = store.pendingTransactionsStale;
        setPendingTransactions(store.pendingTransactionsData.pendingTransactions);
        setLoading(false);
      }
    });
  }, [store]);

  const fetchData = useCallback(async () => {
    if (!enabled) return;
    const currentVersion = ++versionRef.current;
    if (!loadedRef.current) setLoading(true);
    try {
      const db = await getDatabase();
      const pending = await listPendingTransactions(db);
      if (currentVersion !== versionRef.current || !enabled) return;
      staleRef.current = false;
      loadedRef.current = true;
      setPendingTransactions(pending);
      store?.setPendingTransactionsResult({ pendingTransactions: pending });
    } finally {
      if (currentVersion === versionRef.current && enabled) setLoading(false);
    }
  }, [enabled, store]);

  useEffect(() => {
    let cancelled = false;
    const isStale = store ? store.pendingTransactionsStale : staleRef.current;
    if (enabled && (isStale || !loadedRef.current)) void fetchData();
    const unsubscribe = onDataChanged(() => {
      staleRef.current = true;
      if (!cancelled && enabled) void fetchData();
    }, ['pending', 'sms', 'all']);
    const activeVersionRef = versionRef;
    return () => {
      cancelled = true;
      ++activeVersionRef.current;
      unsubscribe();
    };
  }, [enabled, fetchData, store]);

  const clearData = useCallback(() => {
    ++versionRef.current;
    staleRef.current = true;
    loadedRef.current = false;
    setPendingTransactions([]);
  }, []);

  return { pendingTransactions, loading, refresh: fetchData, clearData };
}
