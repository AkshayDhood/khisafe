import { useCallback, useEffect, useRef, useState } from 'react';
import { getDatabase } from '../../../core/database/connection/expoClient';
import { onDataChanged } from '../../../core/database/initialization/notify';
import {
  listPendingSmsTransactions,
  type PendingSmsTransaction,
} from '../../../core/database/repositories/smsReview';
import { useFinanceDataStore } from '../../../providers/FinanceDataContext';

export function useSmsReviewData(enabled: boolean) {
  const store = useFinanceDataStore();
  const [pendingSmsTransactions, setPendingSmsTransactions] = useState<PendingSmsTransaction[]>(
    () => store?.smsReviewData?.pendingSmsTransactions ?? [],
  );
  const [loading, setLoading] = useState(() => (store ? store.smsReviewData === null : true));
  const versionRef = useRef(0);
  const staleRef = useRef(store?.smsReviewData === null || Boolean(store?.smsReviewStale));
  const loadedRef = useRef(Boolean(store?.smsReviewData));

  useEffect(() => {
    if (!store) return;
    return store.subscribe('sms', () => {
      if (!store.smsReviewData) {
        loadedRef.current = false;
        staleRef.current = true;
        setPendingSmsTransactions([]);
      } else {
        loadedRef.current = true;
        staleRef.current = store.smsReviewStale;
        setPendingSmsTransactions(store.smsReviewData.pendingSmsTransactions);
        setLoading(false);
      }
    });
  }, [store]);

  const fetchSmsData = useCallback(async () => {
    if (!enabled) return;
    const currentVersion = ++versionRef.current;
    if (!loadedRef.current) {
      setLoading(true);
    }
    try {
      const db = await getDatabase();
      const pending = await listPendingSmsTransactions(db);

      if (currentVersion !== versionRef.current || !enabled) return;

      staleRef.current = false;
      loadedRef.current = true;
      setPendingSmsTransactions(pending);
      store?.setSmsReviewResult({ pendingSmsTransactions: pending });
    } finally {
      if (currentVersion === versionRef.current && enabled) {
        setLoading(false);
      }
    }
  }, [enabled, store]);

  useEffect(() => {
    let cancelled = false;

    const isStale = store ? store.smsReviewStale : staleRef.current;
    if (enabled && (isStale || !loadedRef.current)) {
      void fetchSmsData();
    }

    const unsubscribe = onDataChanged(() => {
      staleRef.current = true;
      if (!cancelled && enabled) {
        void fetchSmsData();
      }
    }, ['sms', 'all']);

    const activeVersionRef = versionRef;
    return () => {
      cancelled = true;
      ++activeVersionRef.current;
      unsubscribe();
    };
  }, [enabled, fetchSmsData, store]);

  const clearData = useCallback(() => {
    ++versionRef.current;
    staleRef.current = true;
    loadedRef.current = false;
    setPendingSmsTransactions([]);
  }, []);

  return {
    pendingSmsTransactions,
    loading,
    refresh: fetchSmsData,
    clearData,
  };
}
