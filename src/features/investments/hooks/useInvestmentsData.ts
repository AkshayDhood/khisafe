import { useCallback, useEffect, useRef, useState } from 'react';
import { getDatabase } from '../../../core/database/connection/expoClient';
import { onDataChanged } from '../../../core/database/initialization/notify';
import {
  generateDueMutualFundPending,
  generateDueRecurringDepositPending,
  listFixedDeposits,
  listInvestmentActivities,
  listInvestmentModules,
  listMutualFundPendingEntries,
  listMutualFunds,
  listMutualFundSchedules,
  listMutualFundTransactions,
  listMutualFundValuations,
  listRecurringDepositPending,
  listRecurringDeposits,
  listRecurringDepositTransactions,
} from '../../../core/database/repositories';
import { toLocalDateString } from '../../../shared/utils/dates';
import type {
  FixedDeposit,
  InvestmentActivity,
  InvestmentModuleType,
  MutualFund,
  MutualFundPendingEntry,
  MutualFundRecurringSchedule,
  MutualFundTransaction,
  MutualFundValuation,
  RecurringDeposit,
  RecurringDepositPending,
  RecurringDepositTransaction,
} from '../../../shared/types/domain';

export type InvestmentsData = {
  fixedDeposits: FixedDeposit[];
  recurringDeposits: RecurringDeposit[];
  rdTransactions: RecurringDepositTransaction[];
  rdPending: RecurringDepositPending[];
  mutualFunds: MutualFund[];
  mfTransactions: MutualFundTransaction[];
  mfSchedules: MutualFundRecurringSchedule[];
  mfPending: MutualFundPendingEntry[];
  mfValuations: MutualFundValuation[];
  investmentModules: InvestmentModuleType[];
  investmentActivities: InvestmentActivity[];
};

export function useInvestmentsData(enabled: boolean) {
  const [data, setData] = useState<InvestmentsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const versionRef = useRef(0);
  const staleRef = useRef(true);
  const dataRef = useRef<InvestmentsData | null>(null);
  const enabledRef = useRef(enabled);

  useEffect(() => {
    enabledRef.current = enabled;
  }, [enabled]);

  const fetchInvestments = useCallback(async (force = false) => {
    if (!enabledRef.current && !force) return;
    const currentVersion = ++versionRef.current;
    if (dataRef.current === null) {
      setLoading(true);
    }
    setError(null);
    try {
      const db = await getDatabase();
      const today = toLocalDateString();

      await generateDueRecurringDepositPending(db, today);
      await generateDueMutualFundPending(db, today);

      if (currentVersion !== versionRef.current) return;

      const [
        fixedDeposits,
        recurringDeposits,
        rdTransactions,
        rdPending,
        mutualFunds,
        mfTransactions,
        mfSchedules,
        mfPending,
        mfValuations,
        investmentModules,
        investmentActivities,
      ] = await Promise.all([
        listFixedDeposits(db),
        listRecurringDeposits(db),
        listRecurringDepositTransactions(db),
        listRecurringDepositPending(db),
        listMutualFunds(db),
        listMutualFundTransactions(db),
        listMutualFundSchedules(db),
        listMutualFundPendingEntries(db),
        listMutualFundValuations(db),
        listInvestmentModules(db),
        listInvestmentActivities(db),
      ]);

      if (currentVersion !== versionRef.current) return;

      const nextData: InvestmentsData = {
        fixedDeposits,
        recurringDeposits,
        rdTransactions,
        rdPending,
        mutualFunds,
        mfTransactions,
        mfSchedules,
        mfPending,
        mfValuations,
        investmentModules,
        investmentActivities,
      };

      staleRef.current = false;
      dataRef.current = nextData;
      setData(nextData);
    } catch (cause) {
      if (currentVersion === versionRef.current) {
        setError(cause instanceof Error ? cause.message : 'Could not load investments data');
      }
    } finally {
      if (currentVersion === versionRef.current) {
        setLoading(false);
      }
    }
  }, []);

  const fetchInvestmentsRef = useRef(fetchInvestments);

  useEffect(() => {
    fetchInvestmentsRef.current = fetchInvestments;
  }, [fetchInvestments]);

  useEffect(() => {
    if (enabled && (staleRef.current || dataRef.current === null)) {
      void fetchInvestments();
    }
  }, [enabled, fetchInvestments]);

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
