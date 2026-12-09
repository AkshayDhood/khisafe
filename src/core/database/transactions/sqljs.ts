/* eslint-disable @typescript-eslint/no-require-imports */

import type { DbClient, SqlValue } from '../connection/adapter';
import { serializeSqliteWrite } from '../connection/sqliteBusy';

type SqlJsDatabase = {
  exec: (sql: string) => void;
  run: (sql: string, params?: SqlValue[]) => void;
  prepare: (sql: string) => {
    bind: (params: SqlValue[]) => void;
    step: () => boolean;
    getAsObject: () => Record<string, unknown>;
    free: () => void;
  };
};

class SqlJsClient implements DbClient {
  constructor(
    private readonly db: SqlJsDatabase,
    private readonly transactionState = { depth: 0 },
    private readonly inTransaction = false,
  ) {}

  async exec(sql: string, _context?: string): Promise<void> {
    this.db.exec(sql);
  }

  async run(sql: string, params: SqlValue[] = []): Promise<void> {
    this.db.run(sql, params);
  }

  async get<T>(sql: string, params: SqlValue[] = []): Promise<T | undefined> {
    const rows = await this.all<T>(sql, params);
    return rows[0];
  }

  async all<T>(sql: string, params: SqlValue[] = []): Promise<T[]> {
    const stmt = this.db.prepare(sql);
    try {
      stmt.bind(params);
      const rows: T[] = [];
      while (stmt.step()) {
        rows.push(stmt.getAsObject() as T);
      }
      return rows;
    } finally {
      stmt.free();
    }
  }

  async withTransaction<T>(fn: (transactionDb: DbClient) => Promise<T>): Promise<T> {
    const outermost = this.transactionState.depth === 0;
    if (outermost) {
      this.db.run('BEGIN IMMEDIATE');
    }
    this.transactionState.depth += 1;
    let result: T;
    try {
      result = await fn(new SqlJsClient(this.db, this.transactionState, true));
    } catch (error) {
      this.transactionState.depth -= 1;
      if (outermost) {
        try {
          this.db.run('ROLLBACK');
        } catch {
          // Preserve the original transaction error if SQLite already rolled it back.
        }
      }
      throw error;
    }
    this.transactionState.depth -= 1;
    if (outermost) {
      try {
        this.db.run('COMMIT');
      } catch (error) {
        try {
          this.db.run('ROLLBACK');
        } catch {
          // Preserve the commit error if SQLite already rolled it back.
        }
        throw error;
      }
    }
    return result;
  }

  async withExclusiveTransaction<T>(fn: (transactionDb: DbClient) => Promise<T>): Promise<T> {
    if (this.inTransaction) {
      return this.withTransaction(fn);
    }
    return serializeSqliteWrite(() => this.withTransaction(fn));
  }
}

export async function createSqlJsClient(): Promise<SqlJsClient> {
  const path = require('path') as {
    join: (...parts: string[]) => string;
    dirname: (value: string) => string;
  };
  const nodeRequire = require as typeof require & { resolve: (id: string) => string };
  const initSqlJs = require('sql.js') as (config?: {
    locateFile?: (file: string) => string;
  }) => Promise<{ Database: new () => SqlJsDatabase }>;
  const SQL = await initSqlJs({
    locateFile: (file) => path.join(path.dirname(nodeRequire.resolve('sql.js')), file),
  });
  const db = new SQL.Database();
  db.run('PRAGMA foreign_keys = ON');
  db.run('PRAGMA busy_timeout = 5000');
  return new SqlJsClient(db);
}
