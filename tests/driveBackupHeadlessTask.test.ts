import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  DriveBackupBusyError,
  DriveBackupOperationError,
} from '../src/services/drive/driveBackupCoordinator';
import {
  monthlyBackupPeriod,
  nextMonthlyBackupDate,
} from '../src/services/drive/driveBackupSchedule';
import type { DriveBackupMetadata } from '../src/services/drive/driveBackupState';

let registeredTask: ((data?: Record<string, unknown>) => Promise<void>) | null = null;

const mockGetDatabase = jest.fn<() => Promise<unknown>>();
const mockGetGoogleOAuthConfig = jest.fn<() => unknown>();
const mockGetMetadata = jest.fn<() => Promise<DriveBackupMetadata>>();
const mockSaveMetadata = jest.fn<(metadata: DriveBackupMetadata) => Promise<void>>();
const mockExecuteDriveBackup =
  jest.fn<
    (db: unknown, config: unknown, mode: 'manual' | 'automatic') => Promise<DriveBackupMetadata>
  >();
const mockDisableAutoBackupForAuthUnavailable = jest.fn<() => Promise<void>>();
const mockReportResult = jest.fn<(workRequestId: string, outcome: string) => Promise<void>>();
const mockScheduleBackup = jest.fn<(triggerAtEpochMs: number) => Promise<void>>();

jest.doMock('react-native', () => ({
  Platform: { OS: 'android' },
  AppRegistry: {
    registerHeadlessTask: (_key: string, factory: () => unknown) => {
      registeredTask = factory() as (data?: Record<string, unknown>) => Promise<void>;
    },
  },
  AppState: {
    currentState: 'active',
    addEventListener: () => ({ remove: () => undefined }),
  },
}));

jest.doMock('../src/core/database/connection/expoClient', () => ({
  getDatabase: () => mockGetDatabase(),
}));

jest.doMock('../src/core/google/googleOAuthConfig', () => ({
  getGoogleOAuthConfig: () => mockGetGoogleOAuthConfig(),
}));

jest.doMock('../src/services/drive/driveBackupCoordinator', () => {
  const actual = jest.requireActual<typeof import('../src/services/drive/driveBackupCoordinator')>(
    '../src/services/drive/driveBackupCoordinator',
  );
  return {
    DriveBackupBusyError: actual.DriveBackupBusyError,
    DriveBackupOperationError: actual.DriveBackupOperationError,
    executeDriveBackup: (db: unknown, config: unknown, mode: 'manual' | 'automatic') =>
      mockExecuteDriveBackup(db, config, mode),
    disableAutoBackupForAuthUnavailable: () => mockDisableAutoBackupForAuthUnavailable(),
  };
});

jest.doMock('../src/services/drive/driveBackupState', () => ({
  getDriveBackupMetadata: () => mockGetMetadata(),
  saveDriveBackupMetadata: (metadata: DriveBackupMetadata) => mockSaveMetadata(metadata),
}));

jest.doMock('../src/services/drive/driveBackupWorkManager', () => ({
  reportDriveBackupTaskResult: (workRequestId: string, outcome: string) =>
    mockReportResult(workRequestId, outcome),
  scheduleDriveBackgroundBackup: (triggerAtEpochMs: number) => mockScheduleBackup(triggerAtEpochMs),
}));

beforeAll(async () => {
  await import('../src/services/drive/driveBackupHeadlessTask');
});

function makeMetadata(overrides: Partial<DriveBackupMetadata> = {}): DriveBackupMetadata {
  return {
    account: { id: 'drive-user-1', email: 'user@example.com' },
    connectionId: 'conn-1',
    automaticBackupEnabled: true,
    status: 'idle',
    lastErrorCategory: null,
    nextScheduledAt: new Date(Date.now() - 60_000).toISOString(),
    exhaustedPeriod: null,
    ...overrides,
  } as DriveBackupMetadata;
}

describe('driveBackupHeadlessTask execution and outcome reporting', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetDatabase.mockResolvedValue({});
    mockGetGoogleOAuthConfig.mockReturnValue({ androidClientId: 'test-client-id' });
    mockGetMetadata.mockResolvedValue(makeMetadata());
    mockSaveMetadata.mockResolvedValue(undefined);
    mockDisableAutoBackupForAuthUnavailable.mockResolvedValue(undefined);
    mockReportResult.mockResolvedValue(undefined);
    mockScheduleBackup.mockResolvedValue(undefined);
  });

  it('registers the Android headless task on import', () => {
    expect(registeredTask).not.toBeNull();
  });

  it('skips without catch-up and reports cancelled when auto backup is disabled or disconnected', async () => {
    mockGetMetadata.mockResolvedValueOnce(makeMetadata({ automaticBackupEnabled: false }));
    await registeredTask!({ workRequestId: 'dbw-1' });
    expect(mockExecuteDriveBackup).not.toHaveBeenCalled();
    expect(mockReportResult).toHaveBeenCalledWith('dbw-1', 'cancelled');

    jest.clearAllMocks();
    mockGetMetadata.mockResolvedValueOnce(makeMetadata({ account: null }));
    await registeredTask!({ workRequestId: 'dbw-2' });
    expect(mockExecuteDriveBackup).not.toHaveBeenCalled();
    expect(mockReportResult).toHaveBeenCalledWith('dbw-2', 'cancelled');
  });

  it('disables auto backup when account_unavailable', async () => {
    mockGetMetadata.mockResolvedValueOnce(makeMetadata({ status: 'account_unavailable' }));
    await registeredTask!({ workRequestId: 'dbw-3' });
    expect(mockDisableAutoBackupForAuthUnavailable).toHaveBeenCalledTimes(1);
    expect(mockExecuteDriveBackup).not.toHaveBeenCalled();
    expect(mockReportResult).toHaveBeenCalledWith('dbw-3', 'cancelled');
  });

  it('skips exhausted period and reschedules next month', async () => {
    const currentPeriod = monthlyBackupPeriod(new Date());
    mockGetMetadata.mockResolvedValueOnce(
      makeMetadata({ exhaustedPeriod: currentPeriod, nextScheduledAt: null }),
    );
    await registeredTask!({ workRequestId: 'dbw-4' });
    expect(mockExecuteDriveBackup).not.toHaveBeenCalled();
    expect(mockScheduleBackup).toHaveBeenCalledWith(expect.any(Number));
    expect(mockReportResult).toHaveBeenCalledWith('dbw-4', 'success');
  });

  it('skips scheduled run when backup is not due yet', async () => {
    const futureIso = nextMonthlyBackupDate(new Date()).toISOString();
    mockGetMetadata.mockResolvedValueOnce(makeMetadata({ nextScheduledAt: futureIso }));
    await registeredTask!({ workRequestId: 'dbw-5', triggerKind: 'scheduled' });
    expect(mockExecuteDriveBackup).not.toHaveBeenCalled();
    expect(mockScheduleBackup).toHaveBeenCalledWith(Date.parse(futureIso));
    expect(mockReportResult).toHaveBeenCalledWith('dbw-5', 'success');
  });

  it('persists configuration failure and reschedules when OAuth config is missing', async () => {
    mockGetGoogleOAuthConfig.mockReturnValueOnce(null);
    await registeredTask!({ workRequestId: 'dbw-6' });
    expect(mockSaveMetadata).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'failed', lastErrorCategory: 'configuration' }),
    );
    expect(mockScheduleBackup).toHaveBeenCalledTimes(1);
    expect(mockReportResult).toHaveBeenCalledWith('dbw-6', 'failed');
  });

  it('runs automatic backup and schedules next cycle on success', async () => {
    const nextIso = nextMonthlyBackupDate(new Date()).toISOString();
    mockExecuteDriveBackup.mockResolvedValueOnce(
      makeMetadata({ status: 'completed', nextScheduledAt: nextIso }),
    );
    await registeredTask!({ workRequestId: 'dbw-7', triggerKind: 'scheduled' });
    expect(mockExecuteDriveBackup).toHaveBeenCalledWith(
      {},
      { androidClientId: 'test-client-id' },
      'automatic',
    );
    expect(mockScheduleBackup).toHaveBeenCalledWith(Date.parse(nextIso));
    expect(mockReportResult).toHaveBeenCalledWith('dbw-7', 'success');
  });

  it('reports busy when shared lock is held without consuming a retry', async () => {
    mockExecuteDriveBackup.mockRejectedValueOnce(new DriveBackupBusyError());
    await registeredTask!({ workRequestId: 'dbw-8' });
    expect(mockReportResult).toHaveBeenCalledWith('dbw-8', 'busy');
  });

  it('maps DriveBackupOperationError dispositions accurately', async () => {
    const cases: { disposition: DriveBackupOperationError['disposition']; expected: string }[] = [
      { disposition: 'retry_1m', expected: 'retry_1m' },
      { disposition: 'retry_2m', expected: 'retry_2m' },
      { disposition: 'wait_network', expected: 'wait_network' },
      { disposition: 'auth_disabled', expected: 'cancelled' },
      { disposition: 'exhausted', expected: 'failed' },
      { disposition: 'failed', expected: 'failed' },
    ];

    for (const c of cases) {
      jest.clearAllMocks();
      mockGetMetadata.mockResolvedValueOnce(makeMetadata());
      mockExecuteDriveBackup.mockRejectedValueOnce(
        new DriveBackupOperationError('api', `err-${c.disposition}`, c.disposition),
      );
      await registeredTask!({ workRequestId: `dbw-${c.disposition}` });
      expect(mockReportResult).toHaveBeenCalledWith(`dbw-${c.disposition}`, c.expected);
    }
  });

  it('reports wait_network for unexpected errors', async () => {
    mockExecuteDriveBackup.mockRejectedValueOnce(new Error('unexpected failure'));
    await registeredTask!({ workRequestId: 'dbw-unexpected' });
    expect(mockReportResult).toHaveBeenCalledWith('dbw-unexpected', 'wait_network');
  });
});
