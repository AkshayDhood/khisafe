import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { NativeModules } from 'react-native';
import {
  closeSqlCipherConnection,
  createSqlCipherClient,
} from '../src/core/database/connection/sqlCipherClient';

type NativeStub = {
  openDatabase: jest.Mock<() => Promise<void>>;
  exec: jest.Mock<(sql: string, tx: string | null, ctx: string | null) => Promise<void>>;
  run: jest.Mock<(sql: string, params: unknown[], tx: string | null) => Promise<void>>;
  get: jest.Mock<(sql: string, params: unknown[], tx: string | null) => Promise<unknown>>;
  all: jest.Mock<(sql: string, params: unknown[], tx: string | null) => Promise<unknown[]>>;
  beginTransaction: jest.Mock<(parent: string | null) => Promise<string>>;
  commitTransaction: jest.Mock<(tx: string) => Promise<void>>;
  rollbackTransaction: jest.Mock<(tx: string) => Promise<void>>;
  closeConnection: jest.Mock<() => Promise<void>>;
};

function createNativeStub(): NativeStub {
  return {
    openDatabase: jest.fn(async () => undefined),
    exec: jest.fn(async () => undefined),
    run: jest.fn(async () => undefined),
    get: jest.fn(async () => null),
    all: jest.fn(async () => []),
    beginTransaction: jest.fn(async () => 'tx-1'),
    commitTransaction: jest.fn(async () => undefined),
    rollbackTransaction: jest.fn(async () => undefined),
    closeConnection: jest.fn(async () => undefined),
  };
}

describe('sqlCipherClient wrapper and lifecycle', () => {
  const originalModule = NativeModules.KhisafeSqlCipherDatabase;
  let stub: NativeStub;

  beforeEach(() => {
    stub = createNativeStub();
    NativeModules.KhisafeSqlCipherDatabase = stub;
  });

  afterEach(() => {
    NativeModules.KhisafeSqlCipherDatabase = originalModule;
  });

  it('fails closed when native SQLCipher module is missing or incomplete', async () => {
    NativeModules.KhisafeSqlCipherDatabase = undefined;
    await expect(createSqlCipherClient()).rejects.toThrow(/unavailable/i);

    NativeModules.KhisafeSqlCipherDatabase = { openDatabase: jest.fn() };
    await expect(createSqlCipherClient()).rejects.toThrow(/unavailable/i);
  });

  it('delegates CRUD calls and maps null get() results to undefined', async () => {
    const db = await createSqlCipherClient();
    expect(stub.openDatabase).toHaveBeenCalledTimes(1);

    await db.exec('PRAGMA foreign_keys = ON', 'init');
    expect(stub.exec).toHaveBeenCalledWith('PRAGMA foreign_keys = ON', null, 'init');

    await db.run('INSERT INTO t VALUES (?)', ['v1']);
    expect(stub.run).toHaveBeenCalledWith('INSERT INTO t VALUES (?)', ['v1'], null);

    expect(await db.get('SELECT * FROM t WHERE id = ?', ['missing'])).toBeUndefined();

    stub.get.mockResolvedValueOnce({ id: '1' });
    expect(await db.get<{ id: string }>('SELECT * FROM t WHERE id = ?', ['1'])).toEqual({
      id: '1',
    });

    stub.all.mockResolvedValueOnce([{ id: '1' }, { id: '2' }]);
    expect(await db.all('SELECT * FROM t')).toEqual([{ id: '1' }, { id: '2' }]);
  });

  it('commits successful transactions and rolls back failed ones', async () => {
    const db = await createSqlCipherClient();

    const value = await db.withTransaction(async (tx) => {
      await tx.run('INSERT INTO t VALUES (?)', ['ok']);
      return 42;
    });
    expect(value).toBe(42);
    expect(stub.beginTransaction).toHaveBeenCalledWith(null);
    expect(stub.run).toHaveBeenCalledWith('INSERT INTO t VALUES (?)', ['ok'], 'tx-1');
    expect(stub.commitTransaction).toHaveBeenCalledWith('tx-1');
    expect(stub.rollbackTransaction).not.toHaveBeenCalled();

    const boom = new Error('insert failed');
    await expect(
      db.withExclusiveTransaction(async (tx) => {
        await tx.run('INSERT INTO t VALUES (?)', ['bad']);
        throw boom;
      }),
    ).rejects.toBe(boom);
    expect(stub.rollbackTransaction).toHaveBeenCalledWith('tx-1');
  });

  it('throws SqlCipherRollbackError when rollback itself fails', async () => {
    const db = await createSqlCipherClient();
    stub.rollbackTransaction.mockRejectedValueOnce(new Error('rollback failed'));

    await expect(
      db.withTransaction(async () => {
        throw new Error('tx failed');
      }),
    ).rejects.toMatchObject({ name: 'SqlCipherRollbackError' });
  });

  it('drains in-flight reads before closing the native connection', async () => {
    const db = await createSqlCipherClient();
    let releaseRead!: () => void;
    const readPending = new Promise<unknown>((resolve) => {
      releaseRead = () => resolve({ id: 'delayed' });
    });
    stub.get.mockReturnValueOnce(readPending);

    const readPromise = db.get('SELECT 1');
    const closePromise = closeSqlCipherConnection();

    // Close must wait for the in-flight read to finish.
    await Promise.resolve();
    expect(stub.closeConnection).not.toHaveBeenCalled();

    releaseRead();
    await readPromise;
    await closePromise;
    expect(stub.closeConnection).toHaveBeenCalledTimes(1);
  });
});
