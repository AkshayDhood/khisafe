import {
  isPendingTransactionReady,
  pendingTransactionCount,
  pendingTransactionsChanged,
  resolvePendingRefundCategoryId,
  resolvePendingTransactionTarget,
  shouldBlockForLoading,
  shouldShowPendingTransactions,
} from '../../pending-transactions/utils/pendingTransactionNavigation';

export {
  isPendingTransactionReady,
  pendingTransactionCount,
  pendingTransactionsChanged,
  resolvePendingRefundCategoryId,
  resolvePendingTransactionTarget,
  shouldBlockForLoading,
  shouldShowPendingTransactions,
};

export const pendingSmsReviewCount = pendingTransactionCount;
export const shouldShowPendingSmsReview = shouldShowPendingTransactions;
export const pendingSmsReviewsChanged = pendingTransactionsChanged;
export const resolveSmsRefundCategoryId = resolvePendingRefundCategoryId;
export const isSmsReviewReady = isPendingTransactionReady;
export const resolvePendingSmsReviewTarget = resolvePendingTransactionTarget;

export type PendingSmsRefreshSubscription = { remove: () => void };

export function subscribePendingSmsChanges(
  nativeModule: object | null,
  createEmitter: (nativeModule: object) => {
    addListener: (eventName: string, listener: () => void) => PendingSmsRefreshSubscription;
  },
  listener: () => void,
): PendingSmsRefreshSubscription {
  if (!nativeModule) return { remove: () => undefined };
  const emitter = createEmitter(nativeModule);
  return emitter.addListener('khisafePendingSmsChanged', listener);
}

export function createPendingSmsRefreshCoordinator(
  refresh: () => Promise<void>,
  isActive: () => boolean = () => true,
): { request: () => Promise<void>; stop: () => void } {
  let activeRun: Promise<void> | null = null;
  let queued = false;
  let stopped = false;

  const request = (): Promise<void> => {
    if (stopped || !isActive()) return Promise.resolve();
    if (activeRun) {
      queued = true;
      return activeRun;
    }

    const run = (async () => {
      try {
        do {
          queued = false;
          await refresh();
        } while (!stopped && isActive() && queued);
      } finally {
        activeRun = null;
      }
    })();

    activeRun = run;
    return run;
  };

  return {
    request,
    stop: () => {
      stopped = true;
      queued = false;
    },
  };
}
