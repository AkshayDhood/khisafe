import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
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
  const inFlightPromiseRef = useRef<Promise<void> | null>(null);
  const invalidationSeqRef = useRef(0);
  const activeForceRef = useRef(false);

  useEffect(() => {
    enabledRef.current = enabled;
  }, [enabled]);

  useEffect(() => {
    if (!store) return;
    return store.subscribe('home', () => {
      dataRef.current = store.homeData;
      staleRef.current = store.homeStale;
      setData(store.homeData);
      if (store.homeData !== null) {
        setLoading(false);
      }
    });
  }, [store]);

  const fetchHomeData = useCallback(
    async (force = false) => {
      if (!enabledRef.current && !force) return;
      if (force) {
        activeForceRef.current = true;
      }
      if (inFlightPromiseRef.current) {
        return inFlightPromiseRef.current;
      }

      const run = (async () => {
        let shouldRun = true;
        while (shouldRun) {
          shouldRun = false;
          if (!enabledRef.current && !activeForceRef.current) {
            break;
          }
          const startedInvalidationSeq = invalidationSeqRef.current;
          const currentVersion = ++versionRef.current;
          if (dataRef.current === null) {
            setLoading(true);
          }
          try {
            const { homeData, recentCache } = await loadHomeDataFromDb();

            if (currentVersion === versionRef.current) {
              staleRef.current = invalidationSeqRef.current !== startedInvalidationSeq;
              dataRef.current = homeData;
              setData(homeData);
              setError(null);
              if (store) {
                store.setHomeResult(homeData, recentCache);
                store.schedulePrewarm();
              }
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
          if (
            invalidationSeqRef.current !== startedInvalidationSeq &&
            (enabledRef.current || activeForceRef.current)
          ) {
            shouldRun = true;
          }
        }
      })();

      inFlightPromiseRef.current = run;
      try {
        await run;
      } finally {
        if (inFlightPromiseRef.current === run) {
          inFlightPromiseRef.current = null;
          activeForceRef.current = false;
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
      void fetchHomeDataRef.current();
    } else if (enabled && dataRef.current !== null && store) {
      store.schedulePrewarm();
    }
  }, [enabled, store]);

  useEffect(() => {
    const unsubscribe = onDataChanged(async () => {
      staleRef.current = true;
      invalidationSeqRef.current += 1;
      if (enabledRef.current) {
        await fetchHomeDataRef.current();
      }
    }, ['transactions', 'accounts', 'budgets', 'loans', 'recurring', 'sms', 'all']);

    return () => {
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active' || !enabledRef.current) return;
      if (dataRef.current && dataRef.current.currentDate !== toLocalDateString()) {
        staleRef.current = true;
        invalidationSeqRef.current += 1;
        void fetchHomeDataRef.current();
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
    error,
    refresh: () => fetchHomeData(true),
    clearData,
  };
}
