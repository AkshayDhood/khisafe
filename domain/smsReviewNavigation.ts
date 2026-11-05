export function pendingSmsReviewCount(items: readonly { id: string }[]): number {
  return items.length;
}

export function pendingSmsReviewsChanged(
  current: readonly { id: string; updatedAt: string }[],
  next: readonly { id: string; updatedAt: string }[],
): boolean {
  return current.length !== next.length ||
    current.some((item, index) => item.id !== next[index]?.id || item.updatedAt !== next[index]?.updatedAt);
}

export function resolvePendingSmsReviewTarget<T extends { id: string }>(
  items: readonly T[],
  targetId: string | string[] | undefined,
): T | null {
  const id = Array.isArray(targetId) ? targetId[0] : targetId;
  return id ? items.find((item) => item.id === id) ?? null : null;
}

export function shouldBlockForLoading(isLoading: boolean, hasSnapshot: boolean): boolean {
  return isLoading && !hasSnapshot;
}

export const PENDING_SMS_REFRESH_INTERVAL_MS = 1000;
