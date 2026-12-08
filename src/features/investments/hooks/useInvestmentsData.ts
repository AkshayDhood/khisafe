import { useCallback, useEffect, useRef, useState } from 'react';
import {
  loadInvestmentPendingDataFromDb,
  loadInvestmentsDataFromDb,
  type InvestmentsData,
} from '../../../core/data/financeLoaders';
import { onDataChanged } from '../../../core/database/initialization/notify';
import { useFinanceDataStore } from '../../../providers/FinanceDataContext';
import { AppState } from 'react-native';
import { toLocalDateString } from '../../../shared/utils/dates';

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
  const inFlightPromiseRef = useRef<Promise<void> | null>(null);
  const dateRefreshPromiseRef = useRef<Promise<void> | null>(null);
  const invalidationSeqRef = useRef(0);
  const activeForceRef = useRef(false);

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
          setError(null);
          try {
            const nextData = await loadInvestmentsDataFromDb();

            if (currentVersion === versionRef.current) {
              staleRef.current = invalidationSeqRef.current !== startedInvalidationSeq;
              dataRef.current = nextData;
              setData(nextData);
              store?.setInvestmentsResult(nextData);
            }
          } catch (cause) {
            if (currentVersion === versionRef.current) {
              setError(cause instanceof Error ? cause.message : 'Could not load investments data');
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

  const fetchInvestmentsRef = useRef(fetchInvestments);

  useEffect(() => {
    fetchInvestmentsRef.current = fetchInvestments;
  }, [fetchInvestments]);

  const refreshPendingForDate = useCallback(async () => {
    if (!enabledRef.current) return;
    if (dateRefreshPromiseRef.current) {
      await dateRefreshPromiseRef.current;
      return;
    }
    if (inFlightPromiseRef.current) {
      await inFlightPromiseRef.current;
    }

    const currentData = dataRef.current;
    if (!currentData) {
      await fetchInvestmentsRef.current(true);
      return;
    }
    if (currentData.currentDate === toLocalDateString() && !store?.investmentsStale) {
      return;
    }
    if (store?.investmentsStale || staleRef.current) {
      await fetchInvestmentsRef.current(true);
      return;
    }

    const currentVersion = ++versionRef.current;
    const refresh = (async () => {
      try {
        const pending = await loadInvestmentPendingDataFromDb();
        if (currentVersion !== versionRef.current || !enabledRef.current || !dataRef.current) {
          return;
        }
        const nextData = { ...dataRef.current, ...pending };
        dataRef.current = nextData;
        staleRef.current = false;
        setData(nextData);
        setError(null);
        store?.setInvestmentsResult(nextData);
      } catch (cause) {
        if (currentVersion === versionRef.current) {
          setError(cause instanceof Error ? cause.message : 'Could not load investments data');
        }
      }
    })();

    dateRefreshPromiseRef.current = refresh;
    try {
      await refresh;
    } finally {
      if (dateRefreshPromiseRef.current === refresh) {
        dateRefreshPromiseRef.current = null;
      }
    }
  }, [store]);

  const refreshPendingForDateRef = useRef(refreshPendingForDate);

  useEffect(() => {
    refreshPendingForDateRef.current = refreshPendingForDate;
  }, [refreshPendingForDate]);

  useEffect(() => {
    const isStale = store ? store.investmentsStale : staleRef.current;
    if (enabled && (isStale || dataRef.current === null)) {
      void fetchInvestmentsRef.current();
    } else if (enabled && dataRef.current?.currentDate !== toLocalDateString()) {
      void refreshPendingForDateRef.current();
    }
  }, [enabled, store]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active' && enabledRef.current) {
        void refreshPendingForDateRef.current();
      }
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    const unsubscribe = onDataChanged(async () => {
      staleRef.current = true;
      invalidationSeqRef.current += 1;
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

  const refreshIfStale = useCallback(async () => {
    const isStale = store ? store.investmentsStale : staleRef.current;
    if (inFlightPromiseRef.current) {
      await inFlightPromiseRef.current;
      return;
    }
    if (isStale || dataRef.current === null) {
      await fetchInvestments(true);
    } else if (dataRef.current.currentDate !== toLocalDateString()) {
      await refreshPendingForDate();
    }
  }, [fetchInvestments, refreshPendingForDate, store]);

  return {
    data,
    loading,
    error,
    refresh: () => fetchInvestments(true),
    refreshIfStale,
    clearData,
  };
}
