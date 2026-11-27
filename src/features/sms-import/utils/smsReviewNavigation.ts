export function pendingSmsReviewCount(items: readonly { id: string }[]): number {
  return items.length;
}

export function shouldShowPendingSmsReview(smsPermissionGranted: boolean): boolean {
  return Boolean(smsPermissionGranted);
}

export function resolveSmsRefundCategoryId(
  itemCategoryId: string | null,
  categories: readonly { id: string; kind: string; isArchived: boolean }[],
): string | null {
  if (!itemCategoryId) return null;
  const match = categories.find(
    (category) =>
      category.id === itemCategoryId && category.kind === 'expense' && !category.isArchived,
  );
  return match ? match.id : null;
}

export function isSmsReviewReady(input: {
  type: string;
  accountId: string | null;
  categoryId: string | null;
  paymentMethod: string | null;
  linkedTransactionId: string | null;
  counterpartyAccountId: string | null;
}): boolean {
  if (!input.accountId) return false;
  if ((input.type === 'income' || input.type === 'expense') && !input.categoryId) return false;
  if ((input.type === 'income' || input.type === 'expense') && !input.paymentMethod) return false;
  if (input.type === 'refund' && !input.linkedTransactionId && !input.categoryId) return false;
  if (input.type === 'refund' && !input.paymentMethod) return false;
  if (
    (input.type === 'transfer' || input.type === 'credit_card_payment') &&
    !input.counterpartyAccountId
  ) {
    return false;
  }
  return true;
}

export function pendingSmsReviewsChanged(
  current: readonly { id: string; updatedAt: string }[],
  next: readonly { id: string; updatedAt: string }[],
): boolean {
  return (
    current.length !== next.length ||
    current.some(
      (item, index) => item.id !== next[index]?.id || item.updatedAt !== next[index]?.updatedAt,
    )
  );
}

export function resolvePendingSmsReviewTarget<T extends { id: string }>(
  items: readonly T[],
  targetId: string | string[] | undefined,
): T | null {
  const id = Array.isArray(targetId) ? targetId[0] : targetId;
  return id ? (items.find((item) => item.id === id) ?? null) : null;
}

export function shouldBlockForLoading(isLoading: boolean, hasSnapshot: boolean): boolean {
  return isLoading && !hasSnapshot;
}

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
