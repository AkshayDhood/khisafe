import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { GoogleReauthorizationRequiredError } from '../src/core/google/googleTokenManager';
import {
  DEFAULT_GMAIL_SYNC_STATE,
  saveGmailSyncState,
  setEmailDetectionPreference,
} from '../src/services/gmail/gmailSyncState';
import { clearMockSecureStore } from './mocks/expoSecureStore';

let registeredTask: ((data?: Record<string, unknown>) => Promise<void>) | null = null;

const mockGetDatabase = jest.fn<() => Promise<unknown>>();
const mockGetGoogleOAuthConfig = jest.fn<() => unknown>();
const mockClearOrphanedLock = jest.fn<() => Promise<boolean>>();
const mockSynchronize = jest.fn<() => Promise<{ partial: boolean; completedAt: string }>>();
const mockReportTaskResult = jest.fn<(...args: unknown[]) => Promise<void>>();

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

jest.doMock('../src/services/gmail/gmailSyncCoordinator', () => ({
  clearOrphanedGmailSyncLock: () => mockClearOrphanedLock(),
  synchronizeGmailTransactions: () => mockSynchronize(),
}));

jest.doMock('../src/services/gmail/gmailWorkManager', () => ({
  reportGmailTaskResult: (...args: unknown[]) => mockReportTaskResult(...args),
}));

beforeAll(async () => {
  await import('../src/services/gmail/gmailSyncHeadlessTask');
});

describe('gmailSyncHeadlessTask outcome reporting', () => {
  beforeEach(async () => {
    clearMockSecureStore();
    jest.clearAllMocks();

    mockGetDatabase.mockResolvedValue({});
    mockGetGoogleOAuthConfig.mockReturnValue({ androidClientId: 'test-client-id' });
    mockClearOrphanedLock.mockResolvedValue(false);
    mockReportTaskResult.mockResolvedValue(undefined);

    await setEmailDetectionPreference(true);
    await saveGmailSyncState({
      ...DEFAULT_GMAIL_SYNC_STATE,
      account: { id: 'g-1', email: 'user@example.com' },
      connectionId: 'conn-1',
      status: 'idle',
    });
  });

  it('reports success with completedAtMs and disableSchedule=false', async () => {
    const completedAt = '2026-12-31T10:00:00.000Z';
    mockSynchronize.mockResolvedValue({ partial: false, completedAt });

    expect(registeredTask).not.toBeNull();
    await registeredTask!({ workRequestId: 'w-1', mode: 'automatic', cycleId: 'c-1' });

    expect(mockClearOrphanedLock).toHaveBeenCalledTimes(1);
    expect(mockReportTaskResult).toHaveBeenCalledWith(
      'w-1',
      'success',
      Date.parse(completedAt),
      false,
    );
  });

  it('reports partial with completedAtMs and disableSchedule=false', async () => {
    const completedAt = '2026-12-31T11:00:00.000Z';
    mockSynchronize.mockResolvedValue({ partial: true, completedAt });

    await registeredTask!({ workRequestId: 'w-2', mode: 'manual', cycleId: 'c-2' });

    expect(mockReportTaskResult).toHaveBeenCalledWith(
      'w-2',
      'partial',
      Date.parse(completedAt),
      false,
    );
  });

  it('reports failed and keeps schedule enabled for non-auth errors', async () => {
    mockSynchronize.mockRejectedValue(new Error('Network down after 3 attempts'));

    await registeredTask!({ workRequestId: 'w-3', mode: 'automatic', cycleId: 'c-3' });

    expect(mockReportTaskResult).toHaveBeenCalledWith('w-3', 'failed', expect.any(Number), false);
  });

  it('reports cancelled and disables schedule when detection is turned off', async () => {
    await setEmailDetectionPreference(false);

    await registeredTask!({ workRequestId: 'w-4', mode: 'automatic', cycleId: 'c-4' });

    expect(mockSynchronize).not.toHaveBeenCalled();
    expect(mockReportTaskResult).toHaveBeenCalledWith('w-4', 'cancelled', expect.any(Number), true);
  });

  it('reports auth_required and disables schedule on GoogleReauthorizationRequiredError', async () => {
    mockSynchronize.mockRejectedValue(new GoogleReauthorizationRequiredError('Revoked'));

    await registeredTask!({ workRequestId: 'w-5', mode: 'automatic', cycleId: 'c-5' });

    expect(mockReportTaskResult).toHaveBeenCalledWith(
      'w-5',
      'auth_required',
      expect.any(Number),
      true,
    );
  });
});
