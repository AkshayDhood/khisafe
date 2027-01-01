import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import * as SecureStore from 'expo-secure-store';
import {
  DEFAULT_GMAIL_SYNC_INTERVAL_HOURS,
  DEFAULT_GMAIL_SYNC_STATE,
  GmailSyncStateError,
  clearGmailSyncState,
  getAccountGmailCheckpoint,
  getEmailDetectionEnabled,
  getGmailSyncIntervalHours,
  getGmailSyncState,
  normalizeGmailSyncIntervalHours,
  saveAccountGmailCheckpoint,
  saveGmailSyncState,
  setEmailDetectionPreference,
  setGmailSyncIntervalHours,
} from '../src/services/gmail/gmailSyncState';
import { clearMockSecureStore } from './mocks/expoSecureStore';

describe('Gmail sync state (gmailSyncState)', () => {
  beforeEach(() => {
    clearMockSecureStore();
    jest.restoreAllMocks();
  });

  it('normalizes sync interval hours within 1..12 and defaults otherwise', () => {
    expect(normalizeGmailSyncIntervalHours(1)).toBe(1);
    expect(normalizeGmailSyncIntervalHours(12)).toBe(12);
    expect(normalizeGmailSyncIntervalHours('4')).toBe(4);
    expect(normalizeGmailSyncIntervalHours(0)).toBe(DEFAULT_GMAIL_SYNC_INTERVAL_HOURS);
    expect(normalizeGmailSyncIntervalHours(13)).toBe(DEFAULT_GMAIL_SYNC_INTERVAL_HOURS);
    expect(normalizeGmailSyncIntervalHours(2.5)).toBe(DEFAULT_GMAIL_SYNC_INTERVAL_HOURS);
    expect(normalizeGmailSyncIntervalHours('')).toBe(DEFAULT_GMAIL_SYNC_INTERVAL_HOURS);
    expect(normalizeGmailSyncIntervalHours(null)).toBe(DEFAULT_GMAIL_SYNC_INTERVAL_HOURS);
  });

  it('persists and reads sync interval and email detection preferences with safe fallbacks', async () => {
    expect(await getGmailSyncIntervalHours()).toBe(DEFAULT_GMAIL_SYNC_INTERVAL_HOURS);
    expect(await setGmailSyncIntervalHours(3)).toBe(3);
    expect(await getGmailSyncIntervalHours()).toBe(3);
    expect(await setGmailSyncIntervalHours(99)).toBe(DEFAULT_GMAIL_SYNC_INTERVAL_HOURS);

    expect(await getEmailDetectionEnabled()).toBe(false);
    await setEmailDetectionPreference(true);
    expect(await getEmailDetectionEnabled()).toBe(true);
    await setEmailDetectionPreference(false);
    expect(await getEmailDetectionEnabled()).toBe(false);

    jest.spyOn(SecureStore, 'getItemAsync').mockRejectedValueOnce(new Error('Keystore error'));
    expect(await getGmailSyncIntervalHours()).toBe(DEFAULT_GMAIL_SYNC_INTERVAL_HOURS);
    jest.spyOn(SecureStore, 'getItemAsync').mockRejectedValueOnce(new Error('Keystore error'));
    expect(await getEmailDetectionEnabled()).toBe(false);
  });

  it('returns default state when unset, persists and clears valid state', async () => {
    expect(await getGmailSyncState()).toEqual(DEFAULT_GMAIL_SYNC_STATE);

    const state = {
      ...DEFAULT_GMAIL_SYNC_STATE,
      account: { id: 'g-1', email: 'user@example.com' },
      connectionId: 'conn-1',
      status: 'completed' as const,
      lastSuccessfulAt: '2026-12-01T10:00:00.000Z',
      lastAttemptAt: '2026-12-01T10:00:00.000Z',
      checkpointAt: '2026-12-01T09:59:00.000Z',
      lastCycleCompletedAt: '2026-12-01T10:00:00.000Z',
      lastCycleOutcome: 'completed' as const,
      nextScheduledAt: '2026-12-01T16:00:00.000Z',
      currentCycleId: null,
      currentAttempt: 1,
      scheduleGeneration: 2,
      lastErrorCategory: null,
      syncIntervalHours: 4,
    };
    await saveGmailSyncState(state);
    expect(await getGmailSyncState()).toEqual(state);

    await clearGmailSyncState();
    expect(await getGmailSyncState()).toEqual(DEFAULT_GMAIL_SYNC_STATE);
  });

  it('refuses to save an account without connectionId', async () => {
    await expect(
      saveGmailSyncState({
        ...DEFAULT_GMAIL_SYNC_STATE,
        account: { id: 'g-1', email: 'user@example.com' },
        connectionId: null,
      }),
    ).rejects.toThrow(GmailSyncStateError);
  });

  it('repairs missing connectionId and clears stale activeSyncId when not syncing', async () => {
    await SecureStore.setItemAsync(
      'google_gmail_sync_state',
      JSON.stringify({
        account: { id: 'g-1', email: 'user@example.com' },
        connectionId: null,
        activeSyncId: 'stale-sync',
        status: 'failed',
        lastErrorCategory: 'network',
      }),
    );

    const repaired = await getGmailSyncState();
    expect(repaired.connectionId).toBeTruthy();
    expect(repaired.activeSyncId).toBeNull();
    expect(repaired.lastErrorCategory).toBe('network');
  });

  it('throws GmailSyncStateError for corrupted JSON, invalid status, or invalid timestamps', async () => {
    await SecureStore.setItemAsync('google_gmail_sync_state', '{broken-json');
    await expect(getGmailSyncState()).rejects.toThrow(GmailSyncStateError);

    await SecureStore.setItemAsync(
      'google_gmail_sync_state',
      JSON.stringify({ status: 'unknown_status' }),
    );
    await expect(getGmailSyncState()).rejects.toThrow(GmailSyncStateError);

    await SecureStore.setItemAsync(
      'google_gmail_sync_state',
      JSON.stringify({ status: 'idle', lastSuccessfulAt: 'not-a-date' }),
    );
    await expect(getGmailSyncState()).rejects.toThrow(GmailSyncStateError);

    await SecureStore.setItemAsync(
      'google_gmail_sync_state',
      JSON.stringify({ status: 'idle', lastCycleCompletedAt: 'not-a-date' }),
    );
    await expect(getGmailSyncState()).rejects.toThrow(GmailSyncStateError);

    await SecureStore.setItemAsync(
      'google_gmail_sync_state',
      JSON.stringify({ status: 'idle', nextScheduledAt: 'not-a-date' }),
    );
    await expect(getGmailSyncState()).rejects.toThrow(GmailSyncStateError);
  });

  it('preserves account-scoped checkpoint across clearGmailSyncState and isolates different accounts', async () => {
    const checkpointA = {
      checkpointAt: '2026-12-30T10:00:00.000Z',
      lastSuccessfulAt: '2026-12-30T10:00:00.000Z',
      lastCycleCompletedAt: '2026-12-30T10:05:00.000Z',
    };
    await saveAccountGmailCheckpoint('acct-A', checkpointA);
    await clearGmailSyncState();

    // Same account retains its checkpoint after disconnect state clear.
    expect(await getAccountGmailCheckpoint('acct-A')).toEqual(checkpointA);
    // Different account never inherits acct-A's checkpoint.
    expect(await getAccountGmailCheckpoint('acct-B')).toBeNull();
  });
});
