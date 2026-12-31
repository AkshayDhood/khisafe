export function pendingTransactionCount(items: readonly { id: string }[]): number {
  return items.length;
}

export function shouldShowPendingTransactions(): boolean {
  return true;
}

export function resolvePendingRefundCategoryId(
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

export function isPendingTransactionReady(input: {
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

export function pendingTransactionsChanged(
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

export function resolvePendingTransactionTarget<T extends { id: string }>(
  items: readonly T[],
  targetId: string | string[] | undefined,
): T | null {
  const id = Array.isArray(targetId) ? targetId[0] : targetId;
  return id ? (items.find((item) => item.id === id) ?? null) : null;
}

export function shouldBlockForLoading(isLoading: boolean, hasSnapshot: boolean): boolean {
  return isLoading && !hasSnapshot;
}
