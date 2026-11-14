export function visibleLoanHistory<T>(records: T[], expanded: boolean): T[] {
  return expanded ? records : records.slice(0, 2);
}
