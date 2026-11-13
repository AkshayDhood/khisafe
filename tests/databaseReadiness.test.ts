import { describe, expect, it, jest } from '@jest/globals';
import { initializeWithReadiness } from '../src/core/database/connection/databaseReadiness';

describe('SQLite migration readiness', () => {
  it('marks the database unavailable before initialization and ready only afterward', async () => {
    const calls: string[] = [];
    const result = await initializeWithReadiness(
      async () => {
        calls.push('not-ready');
      },
      async () => {
        calls.push('initialize');
        return 'initialized';
      },
      async (value) => {
        calls.push(`ready:${value}`);
      },
    );

    expect(result).toBe('initialized');
    expect(calls).toEqual(['not-ready', 'initialize', 'ready:initialized']);
  });

  it('does not report readiness when initialization fails', async () => {
    const markReady = jest.fn(async (_value: string) => undefined);
    await expect(
      initializeWithReadiness(
        async () => undefined,
        async () => {
          throw new Error('migration failed');
        },
        markReady,
      ),
    ).rejects.toThrow('migration failed');

    expect(markReady).not.toHaveBeenCalled();
  });

  it('does not start initialization if marking the database unavailable fails', async () => {
    const initialize = jest.fn(async () => 'initialized');
    await expect(
      initializeWithReadiness(
        async () => {
          throw new Error('readiness update failed');
        },
        initialize,
        async () => undefined,
      ),
    ).rejects.toThrow('readiness update failed');

    expect(initialize).not.toHaveBeenCalled();
  });
});
