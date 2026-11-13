export type SqlValue = string | number | null;

export interface DbClient {
  exec(sql: string): Promise<void>;
  run(sql: string, params?: SqlValue[]): Promise<void>;
  get<T>(sql: string, params?: SqlValue[]): Promise<T | undefined>;
  all<T>(sql: string, params?: SqlValue[]): Promise<T[]>;
  withTransaction<T>(fn: () => Promise<T>): Promise<T>;
  withExclusiveTransaction<T>(fn: (transactionDb: DbClient) => Promise<T>): Promise<T>;
}
