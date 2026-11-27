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
  const inFlightPromiseRef = useRef<Promise<void> | null>(null);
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

  useEffect(() => {
    const isStale = store ? store.investmentsStale : staleRef.current;
    if (enabled && (isStale || dataRef.current === null)) {
      void fetchInvestmentsRef.current();
    }
  }, [enabled, store]);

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
    }
  }, [fetchInvestments, store]);

  return {
    data,
    loading,
    error,
    refresh: () => fetchInvestments(true),
    refreshIfStale,
    clearData,
  };
}
