export function pendingSmsReviewCount(items: readonly { id: string }[]): number {
  return items.length;
}

export function shouldShowPendingSmsReview(autoAddTransactionsEnabled: boolean): boolean {
  return !autoAddTransactionsEnabled;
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
  let running = false;
  let queued = false;
  let stopped = false;

  const request = async (): Promise<void> => {
    if (stopped || !isActive()) return;
    if (running) {
      queued = true;
      return;
    }
    running = true;
    try {
      do {
        queued = false;
        await refresh();
      } while (!stopped && isActive() && queued);
    } finally {
      running = false;
    }
  };

  return {
    request,
    stop: () => {
      stopped = true;
      queued = false;
    },
  };
}
