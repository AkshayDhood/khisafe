export type DataChangeScope =
  | 'transactions'
  | 'accounts'
  | 'categories'
  | 'budgets'
  | 'loans'
  | 'investments'
  | 'sms'
  | 'pending'
  | 'settings'
  | 'recurring'
  | 'vault'
  | 'all';

export type DataChangeEvent = DataChangeScope | readonly DataChangeScope[];

type Listener = (scope?: DataChangeEvent) => void | Promise<void>;

const listeners = new Map<Listener, Set<DataChangeScope> | null>();

export function onDataChanged(listener: Listener, scopes?: DataChangeScope[]): () => void {
  listeners.set(listener, scopes && scopes.length ? new Set(scopes) : null);
  return () => {
    listeners.delete(listener);
  };
}

export async function notifyDataChanged(
  scope: DataChangeScope | readonly DataChangeScope[] = 'all',
): Promise<void> {
  const scopes = [...new Set(typeof scope === 'string' ? [scope] : scope)];
  if (scopes.length === 0) return;

  const event: DataChangeEvent = scopes.length === 1 ? scopes[0]! : scopes;
  const promises: Promise<void>[] = [];

  for (const [listener, subscribedScopes] of listeners.entries()) {
    if (
      scopes.includes('all') ||
      !subscribedScopes ||
      scopes.some((item) => subscribedScopes.has(item))
    ) {
      try {
        const result = listener(event);
        if (result && typeof (result as Promise<void>).then === 'function') {
          promises.push(
            (result as Promise<void>).catch((cause) => {
              console.warn(
                '[khisafe-notify] listener_failed',
                cause instanceof Error ? cause.name : 'unknown',
              );
            }),
          );
        }
      } catch (cause) {
        console.warn(
          '[khisafe-notify] listener_failed',
          cause instanceof Error ? cause.name : 'unknown',
        );
      }
    }
  }

  if (promises.length > 0) {
    await Promise.all(promises);
  }
}
