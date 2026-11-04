export function createResettableInitializer<T>(initialize: () => Promise<T>): {
  get: () => Promise<T>;
  reset: () => void;
} {
  let current: Promise<T> | null = null;
  return {
    get() {
      if (!current) {
        let attempt: Promise<T>;
        attempt = initialize().catch((cause: unknown) => {
          if (current === attempt) current = null;
          throw cause;
        });
        current = attempt;
      }
      return current;
    },
    reset() {
      current = null;
    },
  };
}
