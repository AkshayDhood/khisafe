export function shouldShowLoadingFeedback(
  isLoading: boolean,
  startedAt: number,
  now: number,
  delayMs = 400,
): boolean {
  return isLoading && now - startedAt >= delayMs;
}
