export type DataChangeScope =
  | 'transactions'
  | 'accounts'
  | 'categories'
  | 'budgets'
  | 'loans'
  | 'investments'
  | 'sms'
  | 'settings'
  | 'recurring'
  | 'vault'
  | 'all';

type Listener = (scope?: DataChangeScope) => void | Promise<void>;

const listeners = new Map<Listener, Set<DataChangeScope> | null>();

export function onDataChanged(listener: Listener, scopes?: DataChangeScope[]): () => void {
  listeners.set(listener, scopes && scopes.length ? new Set(scopes) : null);
  return () => {
    listeners.delete(listener);
  };
}

export async function notifyDataChanged(scope: DataChangeScope = 'all'): Promise<void> {
  const promises: Promise<void>[] = [];
  for (const [listener, subscribedScopes] of listeners.entries()) {
    if (
      scope === 'all' ||
      !subscribedScopes ||
      subscribedScopes.has(scope) ||
      subscribedScopes.has('all')
    ) {
      const result = listener(scope);
      if (result && typeof (result as Promise<void>).then === 'function') {
        promises.push(result as Promise<void>);
      }
    }
  }
  await Promise.all(promises);
}
