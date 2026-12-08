import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { loadLoansDataFromDb, type LoansData } from '../../../core/data/financeLoaders';
import { onDataChanged } from '../../../core/database/initialization/notify';
import { useFinanceDataStore } from '../../../providers/FinanceDataContext';
import { toLocalDateString } from '../../../shared/utils/dates';

export type { LoansData };

export function useLoansData(enabled: boolean) {
  const store = useFinanceDataStore();
  const [data, setData] = useState<LoansData | null>(() => store?.loansData ?? null);
  const [loading, setLoading] = useState(() => (store ? store.loansData === null : true));
  const versionRef = useRef(0);
  const staleRef = useRef(store?.loansData === null || Boolean(store?.loansStale));
  const dataRef = useRef<LoansData | null>(store?.loansData ?? null);
  const enabledRef = useRef(enabled);

  useEffect(() => {
    enabledRef.current = enabled;
  }, [enabled]);

  useEffect(() => {
    if (!store) return;
    return store.subscribe('loans', () => {
      dataRef.current = store.loansData;
      staleRef.current = store.loansStale;
      setData(store.loansData);
      if (store.loansData !== null) {
        setLoading(false);
      }
    });
  }, [store]);

  const fetchLoans = useCallback(async () => {
    if (!enabled) return;
    const currentVersion = ++versionRef.current;
    if (dataRef.current === null) {
      setLoading(true);
    }
    try {
      const nextData = await loadLoansDataFromDb();

      if (currentVersion !== versionRef.current || !enabled) return;

      staleRef.current = false;
      dataRef.current = nextData;
      setData(nextData);
      store?.setLoansResult(nextData);
    } finally {
      if (currentVersion === versionRef.current && enabled) {
        setLoading(false);
      }
    }
  }, [enabled, store]);

  const fetchLoansRef = useRef(fetchLoans);

  useEffect(() => {
    fetchLoansRef.current = fetchLoans;
  }, [fetchLoans]);

  useEffect(() => {
    let cancelled = false;

    const isDateStale =
      dataRef.current !== null && dataRef.current.currentDate !== toLocalDateString();
    const isStale = (store ? store.loansStale : staleRef.current) || isDateStale;
    if (enabled && (isStale || dataRef.current === null)) {
      void fetchLoans();
    }

    const unsubscribe = onDataChanged(() => {
      staleRef.current = true;
      if (!cancelled && enabled) {
        void fetchLoans();
      }
    }, ['loans', 'transactions', 'all']);

    const activeVersionRef = versionRef;
    return () => {
      cancelled = true;
      ++activeVersionRef.current;
      unsubscribe();
    };
  }, [enabled, fetchLoans, store]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active' || !enabledRef.current) return;
      if (dataRef.current && dataRef.current.currentDate !== toLocalDateString()) {
        staleRef.current = true;
        void fetchLoansRef.current();
      }
    });
    return () => subscription.remove();
  }, []);

  const clearData = useCallback(() => {
    ++versionRef.current;
    staleRef.current = true;
    dataRef.current = null;
    setData(null);
  }, []);

  return {
    data,
    loading,
    refresh: fetchLoans,
    clearData,
  };
}
