import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';

const mockDb = { id: 'mock-db' };
const mockGetDatabase = jest.fn(async () => mockDb);
const mockAddInvestmentModule = jest.fn<(...args: unknown[]) => Promise<void>>(
  async () => undefined,
);
const mockCreateFixedDeposit = jest.fn<(...args: unknown[]) => Promise<void>>(
  async () => undefined,
);
const mockCloseFixedDepositEarly = jest.fn<(...args: unknown[]) => Promise<void>>(
  async () => undefined,
);
const mockDeleteMutualFundPending = jest.fn<(...args: unknown[]) => Promise<void>>(
  async () => undefined,
);
const mockSetRecurringDepositPaused = jest.fn<(...args: unknown[]) => Promise<void>>(
  async () => undefined,
);

jest.doMock('../src/core/database/connection/expoClient', () => ({
  getDatabase: () => mockGetDatabase(),
}));

jest.doMock('../src/core/database/repositories', () => ({
  addInvestmentModule: (...args: unknown[]) => mockAddInvestmentModule(...(args as [])),
  createFixedDeposit: (...args: unknown[]) => mockCreateFixedDeposit(...(args as [])),
  closeFixedDepositEarly: (...args: unknown[]) => mockCloseFixedDepositEarly(...(args as [])),
  deleteMutualFundPending: (...args: unknown[]) => mockDeleteMutualFundPending(...(args as [])),
  setRecurringDepositPaused: (...args: unknown[]) => mockSetRecurringDepositPaused(...(args as [])),
}));

let investmentMutations: typeof import('../src/features/investments/services/investmentMutations').investmentMutations;

beforeAll(async () => {
  ({ investmentMutations } =
    await import('../src/features/investments/services/investmentMutations'));
});

describe('investmentMutations service wrapper', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('calls repository with DB and invokes refresh strictly after mutation completes', async () => {
    const order: string[] = [];
    mockAddInvestmentModule.mockImplementationOnce(async () => {
      order.push('mutate');
    });
    const refresh = jest.fn(async () => {
      order.push('refresh');
    });

    await investmentMutations.addModule('fd', refresh);
    expect(mockAddInvestmentModule).toHaveBeenCalledWith(mockDb, 'fd');
    expect(order).toEqual(['mutate', 'refresh']);
  });

  it('propagates repository failure without calling refresh', async () => {
    const boom = new Error('db write failed');
    mockCreateFixedDeposit.mockRejectedValueOnce(boom);
    const refresh = jest.fn(async () => undefined);

    await expect(investmentMutations.createFd({} as never, refresh)).rejects.toBe(boom);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('routes pauseRd, skipMfPending, and closeFdEarly with expected arguments', async () => {
    const refresh = jest.fn(async () => undefined);
    await investmentMutations.pauseRd('rd-1', true, refresh);
    expect(mockSetRecurringDepositPaused).toHaveBeenCalledWith(mockDb, 'rd-1', true);

    await investmentMutations.skipMfPending('mfp-1', refresh);
    expect(mockDeleteMutualFundPending).toHaveBeenCalledWith(mockDb, 'mfp-1');

    const foreclosure = { closureDate: '2026-12-30' } as never;
    await investmentMutations.closeFdEarly('fd-1', foreclosure, refresh);
    expect(mockCloseFixedDepositEarly).toHaveBeenCalledWith(mockDb, 'fd-1', foreclosure);
    expect(refresh).toHaveBeenCalledTimes(3);
  });
});
