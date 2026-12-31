import * as SecureStore from 'expo-secure-store';
import { createId } from '../../shared/utils/ids';

export type GmailSyncStatus =
  'idle' | 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'reconnect_required';

export type GmailSyncErrorCategory =
  | 'authentication'
  | 'permission'
  | 'network'
  | 'rate_limit'
  | 'server'
  | 'api'
  | 'database'
  | 'configuration'
  | 'state';

export type GmailAccount = {
  id: string;
  email: string;
};

export const DEFAULT_GMAIL_SYNC_INTERVAL_HOURS = 6;
export const GMAIL_SYNC_INTERVAL_HOURS_OPTIONS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] as const;
export type GmailSyncIntervalHours = (typeof GMAIL_SYNC_INTERVAL_HOURS_OPTIONS)[number];

export type GmailSyncState = {
  account: GmailAccount | null;
  connectionId: string | null;
  activeSyncId: string | null;
  workRequestId?: string | null;
  lastMode?: 'manual' | 'automatic' | null;
  checkpointAt: string | null;
  lastSuccessfulAt: string | null;
  lastAttemptAt: string | null;
  status: GmailSyncStatus;
  lastErrorCategory: GmailSyncErrorCategory | null;
  detectionEnabled?: boolean;
  syncIntervalHours?: number;
};

const STATE_KEY = 'google_gmail_sync_state';
const EMAIL_DETECTION_PREF_KEY = 'google_gmail_detection_enabled';
const SYNC_INTERVAL_PREF_KEY = 'google_gmail_sync_interval_hours';

export function isGmailSyncActiveStatus(status: GmailSyncStatus): boolean {
  return status === 'queued' || status === 'running';
}

export function normalizeGmailSyncIntervalHours(value: unknown): GmailSyncIntervalHours {
  const numeric =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : NaN;
  if (Number.isInteger(numeric) && numeric >= 1 && numeric <= 12) {
    return numeric as GmailSyncIntervalHours;
  }
  return DEFAULT_GMAIL_SYNC_INTERVAL_HOURS;
}

export async function getGmailSyncIntervalHours(): Promise<GmailSyncIntervalHours> {
  try {
    const raw = await SecureStore.getItemAsync(SYNC_INTERVAL_PREF_KEY);
    return raw === null ? DEFAULT_GMAIL_SYNC_INTERVAL_HOURS : normalizeGmailSyncIntervalHours(raw);
  } catch {
    return DEFAULT_GMAIL_SYNC_INTERVAL_HOURS;
  }
}

export async function setGmailSyncIntervalHours(hours: number): Promise<GmailSyncIntervalHours> {
  const normalized = normalizeGmailSyncIntervalHours(hours);
  await SecureStore.setItemAsync(SYNC_INTERVAL_PREF_KEY, String(normalized));
  return normalized;
}

export async function getEmailDetectionEnabled(): Promise<boolean> {
  try {
    const raw = await SecureStore.getItemAsync(EMAIL_DETECTION_PREF_KEY);
    return raw === null ? true : raw === '1';
  } catch {
    return true;
  }
}

export async function setEmailDetectionPreference(enabled: boolean): Promise<void> {
  await SecureStore.setItemAsync(EMAIL_DETECTION_PREF_KEY, enabled ? '1' : '0');
}

export const DEFAULT_GMAIL_SYNC_STATE: GmailSyncState = {
  account: null,
  connectionId: null,
  activeSyncId: null,
  workRequestId: null,
  lastMode: null,
  checkpointAt: null,
  lastSuccessfulAt: null,
  lastAttemptAt: null,
  status: 'idle',
  lastErrorCategory: null,
};

export class GmailSyncStateError extends Error {
  constructor() {
    super('Gmail synchronization settings could not be read. Reconnect Gmail to continue.');
    this.name = 'GmailSyncStateError';
  }
}

export async function getGmailSyncState(): Promise<GmailSyncState> {
  const raw = await SecureStore.getItemAsync(STATE_KEY);
  if (raw === null) return { ...DEFAULT_GMAIL_SYNC_STATE };

  try {
    const value = JSON.parse(raw) as Partial<GmailSyncState> & { status?: unknown };
    const normalizedStatus = normalizeLegacyStatus(value.status);
    if (!normalizedStatus) throw new Error('Invalid Gmail sync status');
    const account = isAccount(value.account) ? value.account : null;
    const connectionId = account ? (nonEmptyString(value.connectionId) ?? createId()) : null;
    const activeSyncId =
      account && (normalizedStatus === 'running' || normalizedStatus === 'queued')
        ? nonEmptyString(value.activeSyncId)
        : null;
    const workRequestId = account ? nonEmptyString(value.workRequestId) : null;
    const lastMode =
      value.lastMode === 'manual' || value.lastMode === 'automatic' ? value.lastMode : null;
    const checkpointAt = nullableTimestamp(value.checkpointAt);
    const lastSuccessfulAt = nullableTimestamp(value.lastSuccessfulAt);
    const lastAttemptAt = nullableTimestamp(value.lastAttemptAt);
    const state: GmailSyncState = {
      ...DEFAULT_GMAIL_SYNC_STATE,
      ...value,
      status: normalizedStatus,
      account,
      connectionId,
      activeSyncId,
      workRequestId,
      lastMode,
      checkpointAt,
      lastSuccessfulAt,
      lastAttemptAt,
      lastErrorCategory: isErrorCategory(value.lastErrorCategory) ? value.lastErrorCategory : null,
      syncIntervalHours: normalizeGmailSyncIntervalHours(value.syncIntervalHours),
    };
    if (
      value.status !== normalizedStatus ||
      value.connectionId !== connectionId ||
      value.activeSyncId !== activeSyncId
    ) {
      await SecureStore.setItemAsync(STATE_KEY, JSON.stringify(state));
    }
    return state;
  } catch {
    throw new GmailSyncStateError();
  }
}

export async function saveGmailSyncState(state: GmailSyncState): Promise<void> {
  if (state.account && !state.connectionId) {
    throw new GmailSyncStateError();
  }
  await SecureStore.setItemAsync(STATE_KEY, JSON.stringify(state));
}

export async function clearGmailSyncState(): Promise<void> {
  await SecureStore.deleteItemAsync(STATE_KEY);
}

function isAccount(value: unknown): value is GmailAccount {
  if (!value || typeof value !== 'object') return false;
  const account = value as Partial<GmailAccount>;
  return typeof account.id === 'string' && typeof account.email === 'string';
}

function normalizeLegacyStatus(value: unknown): GmailSyncStatus | null {
  if (value === 'syncing') return 'running';
  if (value === 'success') return 'completed';
  if (
    value === 'idle' ||
    value === 'queued' ||
    value === 'running' ||
    value === 'completed' ||
    value === 'failed' ||
    value === 'cancelled' ||
    value === 'reconnect_required'
  ) {
    return value;
  }
  return null;
}

function isErrorCategory(value: unknown): value is GmailSyncErrorCategory {
  return (
    value === 'authentication' ||
    value === 'permission' ||
    value === 'network' ||
    value === 'rate_limit' ||
    value === 'server' ||
    value === 'api' ||
    value === 'database' ||
    value === 'configuration' ||
    value === 'state'
  );
}

function nullableTimestamp(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) {
    throw new Error('Invalid Gmail sync timestamp');
  }
  return value;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}
