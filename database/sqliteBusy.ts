const SQLITE_BUSY_RETRY_LIMIT = 1;
const SQLITE_BUSY_RETRY_DELAY_MS = 100;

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
      await new Promise((resolve) => setTimeout(resolve, SQLITE_BUSY_RETRY_DELAY_MS));
    }
  }
}
