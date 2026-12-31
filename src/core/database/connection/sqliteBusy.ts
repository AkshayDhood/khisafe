const SQLITE_BUSY_RETRY_LIMIT = 2;
const SQLITE_BUSY_BASE_DELAY_MS = 100;
let sqliteWriteQueue: Promise<void> = Promise.resolve();

export function isSqliteBusyError(cause: unknown): boolean {
  if (!cause || typeof cause !== 'object') return false;
  const error = cause as { code?: unknown; message?: unknown };
  const code = typeof error.code === 'string' ? error.code.toUpperCase() : '';
  const message = typeof error.message === 'string' ? error.message : '';
  return code.includes('SQLITE_BUSY') || /SQLITE_BUSY|database is locked/i.test(message);
}

export async function withSqliteBusyRetry<T>(operation: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation();
    } catch (cause) {
      if (attempt >= SQLITE_BUSY_RETRY_LIMIT || !isSqliteBusyError(cause)) throw cause;
      const delayMs = SQLITE_BUSY_BASE_DELAY_MS * Math.pow(2, attempt);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

export function serializeSqliteWrite<T>(operation: () => Promise<T>): Promise<T> {
  const result = sqliteWriteQueue.then(operation);
  sqliteWriteQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}
