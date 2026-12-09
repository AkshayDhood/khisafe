export const discovery = {};

export function useAuthRequest(): [null, null, () => Promise<{ type: string }>] {
  return [null, null, async () => ({ type: 'cancel' })];
}
