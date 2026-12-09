import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import {
  loadInvestmentsDataFromDb,
  loadLoansDataFromDb,
  loadReportsDataFromDb,
  type HomeData,
  type InvestmentsData,
  type LoansData,
  type ReportsData,
} from '../core/data/financeLoaders';
import { onDataChanged, type DataChangeEvent } from '../core/database/initialization/notify';
import { invalidateInvestmentPendingSync } from '../core/database/repositories/investments';
import type { PendingTransaction } from '../shared/types/domain';
import type { VaultCategory, VaultRecoveryInfo } from '../core/vault/types';
import type { VaultItemWithDetails } from '../features/vault/screens/VaultHomeScreen';
import type { RecentTransactionsCache } from '../features/transactions/utils/transactionCache';
import { endOfMonth, startOfMonth, toLocalDateString } from '../shared/utils/dates';

type VaultCacheData = {
  categories: VaultCategory[];
  items: VaultItemWithDetails[];
  unlocked: boolean;
  recoveryInfo?: VaultRecoveryInfo | null;
  decryptionFailureCount?: number;
};

type PendingTransactionsCacheData = {
  pendingTransactions: PendingTransaction[];
};

type ReportsCacheEntry = {
  rangeKey: string;
  currentDate: string;
  data: ReportsData;
};

type CacheSlot =
  'home' | 'recent' | 'reports' | 'loans' | 'investments' | 'pending' | 'vault' | 'tabBar';

export class FinanceDataStore {
  epoch = 0;
  locked = false;

  homeData: HomeData | null = null;
  homeStale = true;

  recentCache: RecentTransactionsCache | null = null;
  recentStale = true;

  reportsEntry: ReportsCacheEntry | null = null;
  reportsStale = true;

  loansData: LoansData | null = null;
  loansStale = true;

  investmentsData: InvestmentsData | null = null;
  investmentsStale = true;

  pendingTransactionsData: PendingTransactionsCacheData | null = null;
  pendingTransactionsStale = true;

  vaultData: VaultCacheData | null = null;
  vaultStale = true;

  nestedInvestment = false;
  private addTransactionHandler: (() => void) | null = null;
  private prewarmedEpoch = -1;
  private prewarming = false;
  private listeners = new Map<CacheSlot, Set<() => void>>();

  subscribe(slot: CacheSlot, listener: () => void): () => void {
    let set = this.listeners.get(slot);
    if (!set) {
      set = new Set();
      this.listeners.set(slot, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
    };
  }

  private emit(slot: CacheSlot): void {
    const set = this.listeners.get(slot);
    if (!set) return;
    for (const listener of set) {
      listener();
    }
  }

  setHomeResult(homeData: HomeData, recentCache: RecentTransactionsCache): void {
    if (this.locked) return;
    this.homeData = homeData;
    this.homeStale = false;
    this.recentCache = recentCache;
    this.recentStale = false;
    this.emit('home');
    this.emit('recent');
  }

  setRecentCache(recentCache: RecentTransactionsCache): void {
    if (this.locked) return;
    this.recentCache = recentCache;
    this.recentStale = false;
    this.emit('recent');
  }

  setReportsResult(entry: ReportsCacheEntry): void {
    if (this.locked) return;
    this.reportsEntry = entry;
    this.reportsStale = false;
    this.emit('reports');
  }

  setLoansResult(loansData: LoansData): void {
    if (this.locked) return;
    this.loansData = loansData;
    this.loansStale = false;
    this.emit('loans');
  }

  setInvestmentsResult(investmentsData: InvestmentsData): void {
    if (this.locked) return;
    this.investmentsData = investmentsData;
    this.investmentsStale = false;
    this.emit('investments');
  }

  setPendingTransactionsResult(data: PendingTransactionsCacheData): void {
    if (this.locked) return;
    this.pendingTransactionsData = data;
    this.pendingTransactionsStale = false;
    this.emit('pending');
  }

  setVaultResult(vaultData: VaultCacheData): void {
    if (this.locked) return;
    this.vaultData = vaultData;
    this.vaultStale = false;
    this.emit('vault');
  }

  setNestedInvestment(nested: boolean): void {
    if (this.nestedInvestment === nested) return;
    this.nestedInvestment = nested;
    this.emit('tabBar');
  }

  registerAddTransaction(handler: (() => void) | null): void {
    this.addTransactionHandler = handler;
  }

  openAddTransaction(): void {
    this.addTransactionHandler?.();
  }

  handleDataChanged(event: DataChangeEvent = 'all'): void {
    const scopes = typeof event === 'string' ? [event] : event;
    if (scopes.includes('all')) {
      invalidateInvestmentPendingSync();
      this.clearAll();
      return;
    }
    if (scopes.includes('transactions')) {
      this.homeStale = true;
      this.recentStale = true;
      this.reportsStale = true;
      this.loansStale = true;
    }
    if (scopes.includes('loans')) {
      this.loansStale = true;
      this.homeStale = true;
      this.reportsStale = true;
      this.recentStale = true;
    }
    if (scopes.includes('accounts') || scopes.includes('categories')) {
      this.homeStale = true;
      this.reportsStale = true;
    }
    if (scopes.includes('budgets') || scopes.includes('recurring')) {
      this.homeStale = true;
    }
    if (scopes.includes('sms') || scopes.includes('pending')) {
      this.pendingTransactionsStale = true;
      this.homeStale = true;
    }
    if (scopes.includes('investments')) {
      this.investmentsStale = true;
    }
    if (scopes.includes('vault')) {
      this.vaultStale = true;
    }
  }

  setLocked(locked: boolean): void {
    if (this.locked === locked) return;
    this.locked = locked;
    if (locked) {
      this.clearAll();
    }
  }

  clearAll(): void {
    this.epoch += 1;
    this.prewarming = false;
    this.homeData = null;
    this.homeStale = true;
    this.recentCache = null;
    this.recentStale = true;
    this.reportsEntry = null;
    this.reportsStale = true;
    this.loansData = null;
    this.loansStale = true;
    this.investmentsData = null;
    this.investmentsStale = true;
    this.pendingTransactionsData = null;
    this.pendingTransactionsStale = true;
    this.vaultData = null;
    this.vaultStale = true;
    this.emit('home');
    this.emit('recent');
    this.emit('reports');
    this.emit('loans');
    this.emit('investments');
    this.emit('pending');
    this.emit('vault');
  }

  schedulePrewarm(): void {
    if (this.locked || this.prewarming || this.prewarmedEpoch === this.epoch) return;
    const startEpoch = this.epoch;
    this.prewarming = true;

    const scheduleAfterFrame = (fn: () => void) => {
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => requestAnimationFrame(fn));
      } else {
        queueMicrotask(fn);
      }
    };

    scheduleAfterFrame(() => {
      void (async () => {
        try {
          if (this.locked || this.epoch !== startEpoch) return;

          if (this.loansData === null || this.loansStale) {
            const loans = await loadLoansDataFromDb();
            if (this.locked || this.epoch !== startEpoch) return;
            if (this.loansData === null || this.loansStale) {
              this.setLoansResult(loans);
            }
          }

          const currentDate = toLocalDateString();
          const monthRange = {
            start: startOfMonth(currentDate),
            end: endOfMonth(currentDate),
          };
          const rangeKey = `${monthRange.start}:${monthRange.end}`;
          if (
            this.reportsEntry === null ||
            this.reportsStale ||
            this.reportsEntry.rangeKey !== rangeKey ||
            this.reportsEntry.currentDate !== currentDate
          ) {
            const reports = await loadReportsDataFromDb(monthRange, currentDate);
            if (this.locked || this.epoch !== startEpoch) return;
            if (this.reportsEntry === null || this.reportsStale) {
              this.setReportsResult({ rangeKey, currentDate, data: reports });
            }
          }

          if (this.investmentsData === null || this.investmentsStale) {
            const investments = await loadInvestmentsDataFromDb();
            if (this.locked || this.epoch !== startEpoch) return;
            if (this.investmentsData === null || this.investmentsStale) {
              this.setInvestmentsResult(investments);
            }
          }

          if (this.epoch === startEpoch) {
            this.prewarmedEpoch = startEpoch;
          }
        } catch {
          // Non-fatal: individual tabs load on demand if background pre-warm fails.
        } finally {
          this.prewarming = false;
        }
      })();
    });
  }
}

const FinanceDataContext = createContext<FinanceDataStore | null>(null);

export function FinanceDataProvider({
  locked,
  children,
}: {
  locked: boolean;
  children: ReactNode;
}) {
  const [store] = useState(() => new FinanceDataStore());

  useEffect(() => {
    store.setLocked(locked);
  }, [locked, store]);

  useEffect(() => {
    return onDataChanged((scope) => {
      store.handleDataChanged(scope);
    });
  }, [store]);

  return <FinanceDataContext.Provider value={store}>{children}</FinanceDataContext.Provider>;
}

export function useFinanceDataStore(): FinanceDataStore | null {
  return useContext(FinanceDataContext);
}

export function useTabBarCoordination(): {
  nestedInvestment: boolean;
  openAddTransaction: () => void;
} {
  const store = useFinanceDataStore();
  const [nestedInvestment, setNestedInvestment] = useState(() => store?.nestedInvestment ?? false);

  useEffect(() => {
    if (!store) return;
    setNestedInvestment(store.nestedInvestment);
    return store.subscribe('tabBar', () => {
      setNestedInvestment(store.nestedInvestment);
    });
  }, [store]);

  return {
    nestedInvestment,
    openAddTransaction: () => store?.openAddTransaction(),
  };
}
