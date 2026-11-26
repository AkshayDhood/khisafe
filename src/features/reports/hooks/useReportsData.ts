import { useCallback, useEffect, useRef, useState } from 'react';
import { loadReportsDataFromDb, type ReportsData } from '../../../core/data/financeLoaders';
import { onDataChanged } from '../../../core/database/initialization/notify';
import { useFinanceDataStore } from '../../../providers/FinanceDataContext';
import type { DateRange } from '../../../shared/types/domain';

export type { ReportsData };

export function useReportsData(enabled: boolean, range: DateRange, currentDate: string) {
  const store = useFinanceDataStore();
  const initialRangeKey = `${range.start}:${range.end}`;
  const initialCached =
    store?.reportsEntry &&
    store.reportsEntry.rangeKey === initialRangeKey &&
    store.reportsEntry.currentDate === currentDate
      ? store.reportsEntry.data
      : null;

  const [data, setData] = useState<ReportsData | null>(() => initialCached);
  const [loading, setLoading] = useState(() => initialCached === null);
  const versionRef = useRef(0);
  const staleRef = useRef(initialCached === null || Boolean(store?.reportsStale));
  const dataRef = useRef<ReportsData | null>(initialCached);
  const lastRangeRef = useRef<string>(initialCached ? initialRangeKey : '');
  const rangeKey = `${range.start}:${range.end}`;

  useEffect(() => {
    if (!store) return;
    return store.subscribe('reports', () => {
      if (store.reportsEntry === null) {
        dataRef.current = null;
        lastRangeRef.current = '';
        setData(null);
        return;
      }
      if (
        store.reportsEntry.rangeKey === rangeKey &&
        store.reportsEntry.currentDate === currentDate
      ) {
        dataRef.current = store.reportsEntry.data;
        lastRangeRef.current = rangeKey;
        staleRef.current = store.reportsStale;
        setData(store.reportsEntry.data);
        setLoading(false);
      }
    });
  }, [store, rangeKey, currentDate]);

  const fetchReports = useCallback(async () => {
    if (!enabled) return;
    const currentVersion = ++versionRef.current;
    if (dataRef.current === null) {
      setLoading(true);
    }
    try {
      const nextData = await loadReportsDataFromDb(range, currentDate);

      if (currentVersion !== versionRef.current || !enabled) return;

      staleRef.current = false;
      dataRef.current = nextData;
      lastRangeRef.current = `${range.start}:${range.end}`;
      setData(nextData);
      store?.setReportsResult({
        rangeKey: `${range.start}:${range.end}`,
        currentDate,
        data: nextData,
      });
    } finally {
      if (currentVersion === versionRef.current && enabled) {
        setLoading(false);
      }
    }
  }, [currentDate, enabled, range, store]);

  useEffect(() => {
    let cancelled = false;
    const storeHasFreshMatch =
      store?.reportsEntry &&
      !store.reportsStale &&
      store.reportsEntry.rangeKey === rangeKey &&
      store.reportsEntry.currentDate === currentDate;

    if (storeHasFreshMatch && dataRef.current === null) {
      dataRef.current = store.reportsEntry!.data;
      lastRangeRef.current = rangeKey;
      staleRef.current = false;
      setData(store.reportsEntry!.data);
      setLoading(false);
    }

    const isStale = store ? store.reportsStale : staleRef.current;
    if (enabled && (isStale || dataRef.current === null || lastRangeRef.current !== rangeKey)) {
      void fetchReports();
    }

    const unsubscribe = onDataChanged(() => {
      staleRef.current = true;
      if (!cancelled && enabled) {
        void fetchReports();
      }
    }, ['transactions', 'loans', 'accounts', 'categories', 'all']);

    const activeVersionRef = versionRef;
    return () => {
      cancelled = true;
      ++activeVersionRef.current;
      unsubscribe();
    };
  }, [currentDate, enabled, fetchReports, rangeKey, store]);

  const clearData = useCallback(() => {
    ++versionRef.current;
    staleRef.current = true;
    dataRef.current = null;
    lastRangeRef.current = '';
    setData(null);
  }, []);

  return {
    data,
    loading,
    refresh: fetchReports,
    clearData,
  };
}
