type Listener = () => void | Promise<void>;

const listeners = new Set<Listener>();

export function onDataChanged(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export async function notifyDataChanged(): Promise<void> {
  for (const listener of listeners) {
    await listener();
  }
}
