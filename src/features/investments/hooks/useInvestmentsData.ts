import { useCallback, useEffect, useRef, useState } from 'react';
import { loadInvestmentsDataFromDb, type InvestmentsData } from '../../../core/data/financeLoaders';
import { onDataChanged } from '../../../core/database/initialization/notify';
import { useFinanceDataStore } from '../../../providers/FinanceDataContext';

export type { InvestmentsData };

export function useInvestmentsData(enabled: boolean) {
  const store = useFinanceDataStore();
  const [data, setData] = useState<InvestmentsData | null>(() => store?.investmentsData ?? null);
  const [loading, setLoading] = useState(() => (store ? store.investmentsData === null : true));
  const [error, setError] = useState<string | null>(null);
  const versionRef = useRef(0);
  const staleRef = useRef(store?.investmentsData === null || Boolean(store?.investmentsStale));
  const dataRef = useRef<InvestmentsData | null>(store?.investmentsData ?? null);
  const enabledRef = useRef(enabled);

  useEffect(() => {
    enabledRef.current = enabled;
  }, [enabled]);

  useEffect(() => {
    if (!store) return;
    return store.subscribe('investments', () => {
      dataRef.current = store.investmentsData;
      staleRef.current = store.investmentsStale;
      setData(store.investmentsData);
      if (store.investmentsData !== null) {
        setLoading(false);
      }
    });
  }, [store]);

  const fetchInvestments = useCallback(
    async (force = false) => {
      if (!enabledRef.current && !force) return;
      const currentVersion = ++versionRef.current;
      if (dataRef.current === null) {
        setLoading(true);
      }
      setError(null);
      try {
        const nextData = await loadInvestmentsDataFromDb();

        if (currentVersion !== versionRef.current) return;

        staleRef.current = false;
        dataRef.current = nextData;
        setData(nextData);
        store?.setInvestmentsResult(nextData);
      } catch (cause) {
        if (currentVersion === versionRef.current) {
          setError(cause instanceof Error ? cause.message : 'Could not load investments data');
        }
      } finally {
        if (currentVersion === versionRef.current) {
          setLoading(false);
        }
      }
    },
    [store],
  );

  const fetchInvestmentsRef = useRef(fetchInvestments);

  useEffect(() => {
    fetchInvestmentsRef.current = fetchInvestments;
  }, [fetchInvestments]);

  useEffect(() => {
    const isStale = store ? store.investmentsStale : staleRef.current;
    if (enabled && (isStale || dataRef.current === null)) {
      void fetchInvestments();
    }
  }, [enabled, fetchInvestments, store]);

  useEffect(() => {
    const unsubscribe = onDataChanged(async () => {
      staleRef.current = true;
      if (enabledRef.current) {
        await fetchInvestmentsRef.current();
      }
    }, ['investments', 'all']);

    return () => {
      unsubscribe();
    };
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
    error,
    refresh: () => fetchInvestments(true),
    clearData,
  };
}
