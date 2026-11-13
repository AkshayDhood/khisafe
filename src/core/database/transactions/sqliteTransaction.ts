import type { DbClient } from '../connection/adapter';
import { serializeSqliteWrite, withSqliteBusyRetry } from '../connection/sqliteBusy';
import { ValidationError } from '../../../shared/utils/validation';

type ScopedSqliteConnection = {
  db: DbClient;
  close: () => Promise<void>;
};

function failureCode(error: unknown): string {
  if (!error || typeof error !== 'object') return 'unknown';
  const cause = error as { code?: unknown; message?: unknown };
  const code = typeof cause.code === 'string' ? cause.code.toUpperCase() : '';
  const message = typeof cause.message === 'string' ? cause.message.toLowerCase() : '';
  if (code.includes('SQLITE_BUSY') || /database is locked|database busy/.test(message))
    return 'database_busy';
  if (code.includes('SQLITE_FULL') || /database or disk is full/.test(message))
    return 'database_full';
  if (code.includes('SQLITE_CORRUPT') || /database disk image is malformed/.test(message))
    return 'database_corrupt';
  return 'sqlite_error';
}

function logFailure(stage: string, error: unknown): void {
  console.error(`[paisa-sqlite] stage=${stage} result=failure code=${failureCode(error)}`);
}

export function sqliteOperationName(sql: string): string {
  const match =
    /^\s*(INSERT|UPDATE|DELETE|REPLACE|SELECT|PRAGMA|CREATE|ALTER|DROP)\b[\s\S]*?/i.exec(sql);
  const verb = match?.[1]?.toUpperCase() ?? 'SQL';
  const target =
    /^\s*(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|UPDATE|DELETE\s+FROM|REPLACE\s+INTO|SELECT[\s\S]*?\s+FROM|PRAGMA|CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?|ALTER\s+TABLE|DROP\s+TABLE)\s+["'`[]?([A-Za-z_][A-Za-z0-9_]*)/i.exec(
      sql,
    )?.[1];
  return `${verb}${target ? `_${target}` : ''}`;
}

export function withSerializedSqliteTransaction<T>(
  openConnection: () => Promise<ScopedSqliteConnection>,
  operation: (transactionDb: DbClient) => Promise<T>,
  busyTimeoutMs: number,
): Promise<T> {
  return serializeSqliteWrite(() =>
    withSqliteBusyRetry(async () => {
      let connection: ScopedSqliteConnection;
      try {
        connection = await openConnection();
      } catch (error) {
        logFailure('connection_open', error);
        throw error;
      }

      let transactionStarted = false;
      let failure: unknown;
      let stage = 'busy_timeout';
      try {
        await connection.db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs}`);
        stage = 'begin_immediate';
        await connection.db.exec('BEGIN IMMEDIATE');
        transactionStarted = true;
        stage = 'transaction_body';
        const result = await operation(connection.db);
        stage = 'commit';
        await connection.db.exec('COMMIT');
        transactionStarted = false;
        return result;
      } catch (error) {
        failure = error;
        if (!(error instanceof ValidationError)) {
          logFailure(stage, error);
        }
        if (transactionStarted) {
          try {
            await connection.db.exec('ROLLBACK');
            transactionStarted = false;
          } catch (rollbackError) {
            logFailure('rollback', rollbackError);
          }
        }
        throw error;
      } finally {
        try {
          await connection.close();
        } catch (closeError) {
          logFailure('connection_close', closeError);
          if (failure === undefined) throw closeError;
        }
      }
    }),
  );
}
