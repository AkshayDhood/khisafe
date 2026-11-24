import { useCallback, useEffect, useRef, useState } from 'react';
import { getDatabase } from '../../../core/database/connection/expoClient';
import { onDataChanged } from '../../../core/database/initialization/notify';
import {
  listPendingSmsTransactions,
  type PendingSmsTransaction,
} from '../../../core/database/repositories/smsReview';
import {
  listCustomSmsRules,
  type CustomSmsRule,
} from '../../../core/database/repositories/smsRules';

export function useSmsReviewData(enabled: boolean) {
  const [pendingSmsTransactions, setPendingSmsTransactions] = useState<PendingSmsTransaction[]>([]);
  const [customSmsRules, setCustomSmsRules] = useState<CustomSmsRule[]>([]);
  const [loading, setLoading] = useState(true);
  const versionRef = useRef(0);
  const staleRef = useRef(true);
  const loadedRef = useRef(false);

  const fetchSmsData = useCallback(async () => {
    if (!enabled) return;
    const currentVersion = ++versionRef.current;
    if (!loadedRef.current) {
      setLoading(true);
    }
    try {
      const db = await getDatabase();
      const [pending, rules] = await Promise.all([
        listPendingSmsTransactions(db),
        listCustomSmsRules(db),
      ]);

      if (currentVersion !== versionRef.current || !enabled) return;

      staleRef.current = false;
      loadedRef.current = true;
      setPendingSmsTransactions(pending);
      setCustomSmsRules(rules);
    } finally {
      if (currentVersion === versionRef.current && enabled) {
        setLoading(false);
      }
    }
  }, [enabled]);

  useEffect(() => {
    let cancelled = false;

    if (enabled && (staleRef.current || !loadedRef.current)) {
      queueMicrotask(() => {
        if (!cancelled && enabled) {
          void fetchSmsData();
        }
      });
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
  }, [enabled, fetchSmsData]);

  const clearData = useCallback(() => {
    ++versionRef.current;
    staleRef.current = true;
    loadedRef.current = false;
    setPendingSmsTransactions([]);
    setCustomSmsRules([]);
  }, []);

  return {
    pendingSmsTransactions,
    customSmsRules,
    loading,
    refresh: fetchSmsData,
    clearData,
  };
}
