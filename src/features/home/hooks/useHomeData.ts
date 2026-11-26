import { useCallback, useEffect, useRef, useState } from 'react';
import { loadHomeDataFromDb, type HomeData } from '../../../core/data/financeLoaders';
import { onDataChanged } from '../../../core/database/initialization/notify';
import { useFinanceDataStore } from '../../../providers/FinanceDataContext';
import { toLocalDateString } from '../../../shared/utils/dates';

export type { HomeData };

export function useHomeData(enabled: boolean) {
  const store = useFinanceDataStore();
  const [data, setData] = useState<HomeData | null>(() => store?.homeData ?? null);
  const [loading, setLoading] = useState(() => (store ? store.homeData === null : true));
  const [error, setError] = useState<string | null>(null);
  const versionRef = useRef(0);
  const staleRef = useRef(true);
  const dataRef = useRef<HomeData | null>(store?.homeData ?? null);
  const enabledRef = useRef(enabled);

  useEffect(() => {
    enabledRef.current = enabled;
  }, [enabled]);

  useEffect(() => {
    if (!store) return;
    return store.subscribe('home', () => {
      dataRef.current = store.homeData;
      setData(store.homeData);
      if (store.homeData !== null) {
        setLoading(false);
      }
    });
  }, [store]);

  const fetchHomeData = useCallback(
    async (force = false) => {
      if (!enabledRef.current && !force) return;
      const currentVersion = ++versionRef.current;
      if (dataRef.current === null) {
        setLoading(true);
      }
      try {
        const { homeData, recentCache } = await loadHomeDataFromDb();

        if (currentVersion !== versionRef.current) return;

        staleRef.current = false;
        dataRef.current = homeData;
        setData(homeData);
        setError(null);
        if (store) {
          store.setHomeResult(homeData, recentCache);
          store.schedulePrewarm();
        }
      } catch (cause) {
        if (currentVersion === versionRef.current) {
          setError(cause instanceof Error ? cause.message : 'Could not load dashboard data');
        }
      } finally {
        if (currentVersion === versionRef.current) {
          setLoading(false);
        }
      }
    },
    [store],
  );

  const fetchHomeDataRef = useRef(fetchHomeData);

  useEffect(() => {
    fetchHomeDataRef.current = fetchHomeData;
  }, [fetchHomeData]);

  useEffect(() => {
    const isDifferentDay = dataRef.current && dataRef.current.currentDate !== toLocalDateString();
    const isStale = store ? store.homeStale : staleRef.current;
    if (enabled && (isStale || dataRef.current === null || isDifferentDay)) {
      void fetchHomeData();
    } else if (enabled && dataRef.current !== null && store) {
      store.schedulePrewarm();
    }
  }, [enabled, fetchHomeData, store]);

  useEffect(() => {
    const unsubscribe = onDataChanged(async () => {
      staleRef.current = true;
      if (enabledRef.current) {
        await fetchHomeDataRef.current();
      }
    }, ['transactions', 'accounts', 'budgets', 'loans', 'recurring', 'sms', 'all']);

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
    refresh: () => fetchHomeData(true),
    clearData,
  };
}
