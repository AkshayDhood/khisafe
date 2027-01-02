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

export type GmailSyncWindowKind = 'rolling_7_days' | 'initial_7_days' | 'incremental';

export type GmailSyncSummary = {
  workRequestId: string | null;
  mode: 'manual' | 'automatic';
  status: 'completed' | 'partial' | 'failed';
  windowKind?: GmailSyncWindowKind;
  windowStartAt?: string | null;
  windowEndAt?: string | null;
  discoveredMessages: number;
  checkedMessages: number;
  fullMessagesFetched?: number;
  normalPages?: number;
  normalQueryMatches?: number;
  normalUniqueIds?: number;
  retryIdsSelected?: number;
  retryFetchSuccesses?: number;
  retryFetchFailures?: number;
  outsideSevenDayWindow?: number;
  nonBankSendersSkipped: number;
  inlineImagesIgnored?: number;
  filterRejectedMessages: number;
  attachmentsSkipped: number;
  parserSkippedMessages: number;
  permanentlyDeletedSkipped?: number;
  parsedMessages?: number;
  parsedTransactions: number;
  insertedTransactions: number;
  duplicateTransactions: number;
  failedMessages: number;
  retryPendingMessages: number;
  deferredMessages?: number;
  expiredMessages?: number;
  attentionMessages: number;
  partial: boolean;
  completedAt: string;
};

export type GmailSyncCycleOutcome = 'completed' | 'partial' | 'failed' | 'cancelled';

export type GmailSyncState = {
  account: GmailAccount | null;
  connectionId: string | null;
  activeSyncId: string | null;
  workRequestId?: string | null;
  lastMode?: 'manual' | 'automatic' | null;
  /** Mail-fetch checkpoint timestamp (never used to schedule the next cycle). */
  checkpointAt: string | null;
  /** Latest successful/partial mail-fetch completion timestamp (checkpoint family). */
  lastSuccessfulAt: string | null;
  lastAttemptAt: string | null;
  /** Cycle-completion anchor timestamp: advances after success, partial, AND final failure. */
  lastCycleCompletedAt?: string | null;
  lastCycleOutcome?: GmailSyncCycleOutcome | null;
  /** Computed next automatic cycle trigger time (`lastCycleCompletedAt + intervalHours`). */
  nextScheduledAt?: string | null;
  currentCycleId?: string | null;
  currentAttempt?: number;
  scheduleGeneration?: number;
  status: GmailSyncStatus;
  lastErrorCategory: GmailSyncErrorCategory | null;
  detectionEnabled?: boolean;
  syncIntervalHours?: number;
  lastResult?: GmailSyncSummary | null;
  pendingManualResults?: GmailSyncSummary[];
  pendingManualWorkRequestId?: string | null;
  lastShownManualResultId?: string | null;
};

let stateWriteQueue: Promise<unknown> = Promise.resolve();

export function updateGmailSyncState(
  updater: (current: GmailSyncState) => GmailSyncState,
): Promise<GmailSyncState> {
  const task = stateWriteQueue
    .catch(() => undefined)
    .then(async () => {
      const current = await getGmailSyncState();
      const next = updater(current);
      if (next !== current) {
        await saveGmailSyncState(next);
      }
      return next;
    });
  stateWriteQueue = task;
  return task;
}

export const MAX_PENDING_MANUAL_RESULTS = 20;

export function upsertPendingManualResult(
  existing: readonly GmailSyncSummary[] | undefined,
  candidate: GmailSyncSummary,
): GmailSyncSummary[] {
  const list = [...(existing ?? [])];
  if (candidate.mode !== 'manual' || !candidate.workRequestId) return list;
  const index = list.findIndex((item) => item.workRequestId === candidate.workRequestId);
  if (index >= 0) {
    list[index] = pickLatestSyncResult(list[index], candidate);
  } else {
    list.push(candidate);
  }
  return list.length > MAX_PENDING_MANUAL_RESULTS ? list.slice(-MAX_PENDING_MANUAL_RESULTS) : list;
}

export function pickLatestSyncResult(
  existing: GmailSyncSummary | null | undefined,
  candidate: GmailSyncSummary,
): GmailSyncSummary {
  if (!existing) return candidate;
  const existingMs = Date.parse(existing.completedAt);
  const candidateMs = Date.parse(candidate.completedAt);
  if (!Number.isFinite(existingMs)) return candidate;
  if (!Number.isFinite(candidateMs)) return existing;
  return candidateMs >= existingMs ? candidate : existing;
}

const STATE_KEY = 'google_gmail_sync_state';
const EMAIL_DETECTION_PREF_KEY = 'google_gmail_detection_enabled';
const SYNC_INTERVAL_PREF_KEY = 'google_gmail_sync_interval_hours';
const ACCOUNT_CHECKPOINT_KEY_PREFIX = 'google_gmail_checkpoint_v1_';

export type GmailAccountCheckpoint = {
  checkpointAt: string | null;
  lastSuccessfulAt: string | null;
  lastCycleCompletedAt: string | null;
};

function accountCheckpointKey(accountId: string): string {
  // SecureStore keys permit alphanumeric, '.', '-', and '_'.
  const sanitized = accountId.replace(/[^a-zA-Z0-9._-]/g, '_');
  return `${ACCOUNT_CHECKPOINT_KEY_PREFIX}${sanitized}`;
}

export async function getAccountGmailCheckpoint(
  accountId: string,
): Promise<GmailAccountCheckpoint | null> {
  if (!accountId.trim()) return null;
  try {
    const raw = await SecureStore.getItemAsync(accountCheckpointKey(accountId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<GmailAccountCheckpoint>;
    return {
      checkpointAt: nullableTimestamp(parsed.checkpointAt),
      lastSuccessfulAt: nullableTimestamp(parsed.lastSuccessfulAt),
      lastCycleCompletedAt: nullableTimestamp(parsed.lastCycleCompletedAt),
    };
  } catch {
    return null;
  }
}

export async function saveAccountGmailCheckpoint(
  accountId: string,
  checkpoint: GmailAccountCheckpoint,
): Promise<void> {
  if (!accountId.trim()) return;
  try {
    await SecureStore.setItemAsync(accountCheckpointKey(accountId), JSON.stringify(checkpoint));
  } catch {
    // Ignore non-fatal mirror failures; primary state remains persisted.
  }
}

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

export const GMAIL_MIN_OVERDUE_DELAY_MS = 5_000;

/**
 * Computes the next automatic cycle trigger timestamp from a persisted cycle anchor.
 * If a clock rollback left [anchorMs] ahead of [nowMs], clamps the effective anchor to
 * [nowMs] so scheduling recovers to `now + interval` instead of postponing indefinitely
 * or triggering an immediate retry loop.
 */
export function computeNextGmailCycleAtMs(
  anchorMs: number | null,
  intervalHours: number,
  nowMs: number = Date.now(),
): { nextTriggerMs: number; effectiveAnchorMs: number | null; anchorWasFuture: boolean } {
  const intervalMs = normalizeGmailSyncIntervalHours(intervalHours) * 60 * 60_000;
  if (anchorMs === null || !Number.isFinite(anchorMs)) {
    return { nextTriggerMs: nowMs + intervalMs, effectiveAnchorMs: null, anchorWasFuture: false };
  }
  if (anchorMs > nowMs) {
    return { nextTriggerMs: nowMs + intervalMs, effectiveAnchorMs: nowMs, anchorWasFuture: true };
  }
  return {
    nextTriggerMs: Math.max(nowMs + GMAIL_MIN_OVERDUE_DELAY_MS, anchorMs + intervalMs),
    effectiveAnchorMs: anchorMs,
    anchorWasFuture: false,
  };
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
    return raw === '1';
  } catch {
    return false;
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
  lastCycleCompletedAt: null,
  lastCycleOutcome: null,
  nextScheduledAt: null,
  currentCycleId: null,
  currentAttempt: 0,
  scheduleGeneration: 0,
  status: 'idle',
  lastErrorCategory: null,
  lastResult: null,
  pendingManualResults: [],
  pendingManualWorkRequestId: null,
  lastShownManualResultId: null,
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
    const lastCycleCompletedAt = nullableTimestamp(value.lastCycleCompletedAt);
    const nextScheduledAt = nullableTimestamp(value.nextScheduledAt);
    const lastCycleOutcome =
      value.lastCycleOutcome === 'completed' ||
      value.lastCycleOutcome === 'partial' ||
      value.lastCycleOutcome === 'failed' ||
      value.lastCycleOutcome === 'cancelled'
        ? value.lastCycleOutcome
        : null;
    const currentCycleId = nonEmptyString(value.currentCycleId);
    const currentAttempt = nonNegativeInt(value.currentAttempt);
    const scheduleGeneration = nonNegativeInt(value.scheduleGeneration);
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
      lastCycleCompletedAt,
      lastCycleOutcome,
      nextScheduledAt,
      currentCycleId,
      currentAttempt,
      scheduleGeneration,
      lastErrorCategory: isErrorCategory(value.lastErrorCategory) ? value.lastErrorCategory : null,
      syncIntervalHours: normalizeGmailSyncIntervalHours(value.syncIntervalHours),
      lastResult: normalizeSyncSummary(value.lastResult),
      pendingManualResults: account
        ? normalizePendingManualResults(value.pendingManualResults)
        : [],
      pendingManualWorkRequestId: account ? nonEmptyString(value.pendingManualWorkRequestId) : null,
      lastShownManualResultId: account ? nonEmptyString(value.lastShownManualResultId) : null,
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

function nonNegativeInt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

function normalizeWindowKind(value: unknown): GmailSyncWindowKind | undefined {
  if (value === 'rolling_7_days' || value === 'initial_7_days' || value === 'incremental') {
    return value;
  }
  return undefined;
}

function normalizeNullableIso(value: unknown): string | null {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return null;
  return value;
}

function normalizeSyncSummary(value: unknown): GmailSyncSummary | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Partial<GmailSyncSummary>;
  if (
    (record.mode !== 'manual' && record.mode !== 'automatic') ||
    (record.status !== 'completed' && record.status !== 'partial' && record.status !== 'failed') ||
    typeof record.completedAt !== 'string' ||
    !Number.isFinite(Date.parse(record.completedAt))
  ) {
    return null;
  }
  const windowKind = normalizeWindowKind(record.windowKind);
  return {
    workRequestId: nonEmptyString(record.workRequestId),
    mode: record.mode,
    status: record.status,
    ...(windowKind ? { windowKind } : {}),
    windowStartAt: normalizeNullableIso(record.windowStartAt),
    windowEndAt: normalizeNullableIso(record.windowEndAt),
    discoveredMessages: nonNegativeInt(record.discoveredMessages),
    checkedMessages: nonNegativeInt(record.checkedMessages),
    fullMessagesFetched: nonNegativeInt(record.fullMessagesFetched),
    normalPages: nonNegativeInt(record.normalPages),
    normalQueryMatches: nonNegativeInt(record.normalQueryMatches),
    normalUniqueIds: nonNegativeInt(record.normalUniqueIds),
    retryIdsSelected: nonNegativeInt(record.retryIdsSelected),
    retryFetchSuccesses: nonNegativeInt(record.retryFetchSuccesses),
    retryFetchFailures: nonNegativeInt(record.retryFetchFailures),
    outsideSevenDayWindow: nonNegativeInt(record.outsideSevenDayWindow),
    nonBankSendersSkipped: nonNegativeInt(record.nonBankSendersSkipped),
    inlineImagesIgnored: nonNegativeInt(record.inlineImagesIgnored),
    filterRejectedMessages: nonNegativeInt(record.filterRejectedMessages),
    attachmentsSkipped: nonNegativeInt(record.attachmentsSkipped),
    parserSkippedMessages: nonNegativeInt(record.parserSkippedMessages),
    permanentlyDeletedSkipped: nonNegativeInt(record.permanentlyDeletedSkipped),
    parsedMessages: nonNegativeInt(record.parsedMessages),
    parsedTransactions: nonNegativeInt(record.parsedTransactions),
    insertedTransactions: nonNegativeInt(record.insertedTransactions),
    duplicateTransactions: nonNegativeInt(record.duplicateTransactions),
    failedMessages: nonNegativeInt(record.failedMessages),
    retryPendingMessages: nonNegativeInt(record.retryPendingMessages),
    deferredMessages: nonNegativeInt(record.deferredMessages),
    expiredMessages: nonNegativeInt(record.expiredMessages),
    attentionMessages: nonNegativeInt(record.attentionMessages),
    partial: Boolean(record.partial),
    completedAt: record.completedAt,
  };
}

export function formatGmailSearchWindowLabel(summary: {
  windowKind?: GmailSyncWindowKind;
  windowStartAt?: string | null;
  windowEndAt?: string | null;
  mode?: 'manual' | 'automatic';
}): string {
  if (summary.windowKind === 'rolling_7_days') {
    return 'last 7 days';
  }
  if (summary.windowKind === 'initial_7_days') {
    return 'initial 7-day window';
  }
  if (summary.windowKind === 'incremental') {
    const startText = formatSyncTimestamp(summary.windowStartAt);
    return startText ? `incremental window since ${startText}` : 'incremental window';
  }
  return summary.mode === 'manual' ? 'last 7 days' : 'last sync window';
}

export type GmailSyncDisplayStatus =
  | 'Never synced'
  | 'Queued'
  | 'Syncing'
  | 'Completed'
  | 'Partially completed'
  | 'Failed'
  | 'Cancelled'
  | 'Reconnect required'
  | 'Off (disabled)';

export type GmailSyncStatusView = {
  statusLabel: GmailSyncDisplayStatus;
  lastAttemptAt: string | null;
  lastSuccessfulAt: string | null;
  windowLabel: string | null;
  discoveredMessages: number;
  checkedMessages: number;
  nonBankSendersSkipped: number;
  filterRejectedMessages: number;
  parserSkippedMessages: number;
  parsedMessages: number;
  parsedTransactions: number;
  insertedTransactions: number;
  duplicateTransactions: number;
  failedMessages: number;
  retryPendingMessages: number;
  retryFetchSuccesses: number;
  retryFetchFailures: number;
  deferredMessages: number;
  expiredMessages: number;
  attentionMessages: number;
  hasAttention: boolean;
  formattedLine: string;
};

function formatSyncTimestamp(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return null;
  return new Date(parsed).toLocaleString();
}

export function getGmailSyncStatusSummary(
  gmail:
    | {
        state: GmailSyncState;
        syncing: boolean;
        detectionEnabled: boolean;
      }
    | null
    | undefined,
): GmailSyncStatusView {
  const empty: GmailSyncStatusView = {
    statusLabel: 'Reconnect required',
    lastAttemptAt: null,
    lastSuccessfulAt: null,
    windowLabel: null,
    discoveredMessages: 0,
    checkedMessages: 0,
    nonBankSendersSkipped: 0,
    filterRejectedMessages: 0,
    parserSkippedMessages: 0,
    parsedMessages: 0,
    parsedTransactions: 0,
    insertedTransactions: 0,
    duplicateTransactions: 0,
    failedMessages: 0,
    retryPendingMessages: 0,
    retryFetchSuccesses: 0,
    retryFetchFailures: 0,
    deferredMessages: 0,
    expiredMessages: 0,
    attentionMessages: 0,
    hasAttention: false,
    formattedLine: 'Reconnect required',
  };
  if (!gmail || !gmail.state.account) return empty;

  const { state, syncing, detectionEnabled } = gmail;
  const lastResult = state.lastResult ?? null;
  let statusLabel: GmailSyncDisplayStatus;
  if (!detectionEnabled) {
    statusLabel = 'Off (disabled)';
  } else if (state.status === 'reconnect_required') {
    statusLabel = 'Reconnect required';
  } else if (state.status === 'queued') {
    statusLabel = 'Queued';
  } else if (syncing || state.status === 'running') {
    statusLabel = 'Syncing';
  } else if (state.status === 'cancelled') {
    statusLabel = 'Cancelled';
  } else if (lastResult?.status === 'partial' || lastResult?.partial) {
    statusLabel = 'Partially completed';
  } else if (state.status === 'failed') {
    statusLabel = 'Failed';
  } else if (state.status === 'completed' || state.lastSuccessfulAt) {
    statusLabel = 'Completed';
  } else {
    statusLabel = 'Never synced';
  }

  const windowLabel = lastResult ? formatGmailSearchWindowLabel(lastResult) : null;
  const discoveredMessages = lastResult?.discoveredMessages ?? 0;
  const checkedMessages = lastResult?.checkedMessages ?? 0;
  const nonBankSendersSkipped = lastResult?.nonBankSendersSkipped ?? 0;
  const filterRejectedMessages = lastResult?.filterRejectedMessages ?? 0;
  const parserSkippedMessages = lastResult?.parserSkippedMessages ?? 0;
  const parsedMessages = lastResult?.parsedMessages ?? 0;
  const parsedTransactions = lastResult?.parsedTransactions ?? 0;
  const insertedTransactions = lastResult?.insertedTransactions ?? 0;
  const duplicateTransactions = lastResult?.duplicateTransactions ?? 0;
  const failedMessages = lastResult?.failedMessages ?? 0;
  const retryPendingMessages = lastResult?.retryPendingMessages ?? 0;
  const retryFetchSuccesses = lastResult?.retryFetchSuccesses ?? 0;
  const retryFetchFailures = lastResult?.retryFetchFailures ?? 0;
  const deferredMessages = lastResult?.deferredMessages ?? 0;
  const expiredMessages = lastResult?.expiredMessages ?? 0;
  const attentionMessages = lastResult?.attentionMessages ?? 0;
  const hasAttention =
    failedMessages > 0 ||
    retryPendingMessages > 0 ||
    deferredMessages > 0 ||
    expiredMessages > 0 ||
    attentionMessages > 0;

  const parts: string[] = [statusLabel];
  const lastAttemptText = formatSyncTimestamp(state.lastAttemptAt);
  if (lastAttemptText) parts.push(`Last attempt: ${lastAttemptText}`);
  if (windowLabel) parts.push(`Window: ${windowLabel}`);
  if (lastResult) {
    const countParts: string[] = [];
    if (insertedTransactions > 0) countParts.push(`${insertedTransactions} added`);
    if (duplicateTransactions > 0) countParts.push(`${duplicateTransactions} duplicate`);
    if (failedMessages > 0) countParts.push(`${failedMessages} failed`);
    if (retryPendingMessages > 0) countParts.push(`${retryPendingMessages} retry pending`);
    if (deferredMessages > 0) countParts.push(`${deferredMessages} deferred`);
    if (expiredMessages > 0) countParts.push(`${expiredMessages} expired`);
    if (attentionMessages > 0) countParts.push(`${attentionMessages} need attention`);
    if (countParts.length > 0) parts.push(countParts.join(', '));
  }

  return {
    statusLabel,
    lastAttemptAt: state.lastAttemptAt,
    lastSuccessfulAt: state.lastSuccessfulAt,
    windowLabel,
    discoveredMessages,
    checkedMessages,
    nonBankSendersSkipped,
    filterRejectedMessages,
    parserSkippedMessages,
    parsedMessages,
    parsedTransactions,
    insertedTransactions,
    duplicateTransactions,
    failedMessages,
    retryPendingMessages,
    retryFetchSuccesses,
    retryFetchFailures,
    deferredMessages,
    expiredMessages,
    attentionMessages,
    hasAttention,
    formattedLine: parts.join(' · '),
  };
}

function normalizePendingManualResults(value: unknown): GmailSyncSummary[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const results: GmailSyncSummary[] = [];
  for (const item of value) {
    const normalized = normalizeSyncSummary(item);
    if (
      !normalized ||
      normalized.mode !== 'manual' ||
      !normalized.workRequestId ||
      seen.has(normalized.workRequestId)
    ) {
      continue;
    }
    seen.add(normalized.workRequestId);
    results.push(normalized);
  }
  return results.length > MAX_PENDING_MANUAL_RESULTS
    ? results.slice(-MAX_PENDING_MANUAL_RESULTS)
    : results;
}
