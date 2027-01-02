import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { getDatabase } from '../core/database/connection/expoClient';
import { GOOGLE_GMAIL_READONLY_SCOPE } from '../core/google/googlePermissions';
import {
  isGmailSyncDue,
  reconcileGmailSyncState,
  synchronizeGmailTransactions,
  type GmailSyncMode,
} from '../services/gmail/gmailSyncCoordinator';
import {
  clearGmailSyncState,
  computeNextGmailCycleAtMs,
  DEFAULT_GMAIL_SYNC_INTERVAL_HOURS,
  DEFAULT_GMAIL_SYNC_STATE,
  getAccountGmailCheckpoint,
  getEmailDetectionEnabled,
  getGmailSyncIntervalHours,
  getGmailSyncState,
  isGmailSyncActiveStatus,
  saveAccountGmailCheckpoint,
  setEmailDetectionPreference,
  setGmailSyncIntervalHours as persistGmailSyncIntervalHours,
  updateGmailSyncState,
  type GmailSyncState,
  type GmailSyncSummary,
} from '../services/gmail/gmailSyncState';
import { dismissGmailSyncNotification } from '../services/gmail/gmailSyncNotifications';
import {
  cancelGmailBackgroundSync,
  cancelGmailSyncSchedule,
  enqueueGmailBackgroundSync,
  getGmailScheduleStatus,
  isGmailSchedulerAvailable,
  isGmailWorkManagerAvailable,
  scheduleGmailSync,
  subscribeGmailWorkState,
} from '../services/gmail/gmailWorkManager';
import { createId } from '../shared/utils/ids';
import { useGoogleAuth } from './GoogleAuthContext';
import {
  GoogleGmailContext,
  type GmailSyncDispatchResult,
  type GoogleGmailController,
} from './GoogleGmailContext';

/**
 * Independent Gmail Sync feature provider.
 *
 * Consumes shared Google authentication strictly via [useGoogleAuth].
 * Has zero dependency on Google Drive Backup.
 */
export function GmailSyncProvider({
  appUnlocked,
  children,
}: {
  appUnlocked: boolean;
  children: ReactNode;
}) {
  const googleAuth = useGoogleAuth();
  const oauthConfig = googleAuth?.oauthConfig ?? null;
  const configurationError = googleAuth?.configurationError ?? null;

  const [gmailState, setGmailState] = useState<GmailSyncState>(DEFAULT_GMAIL_SYNC_STATE);
  const [gmailLoading, setGmailLoading] = useState(true);
  const [gmailSyncing, setGmailSyncing] = useState(false);
  const [emailDetectionEnabled, setEmailDetectionEnabledState] = useState(false);
  const [gmailSyncIntervalHours, setGmailSyncIntervalHoursState] = useState<number>(
    DEFAULT_GMAIL_SYNC_INTERVAL_HOURS,
  );
  const [gmailUiError, setGmailUiError] = useState<string | null>(null);

  const gmailOperationCount = useRef(0);
  const acknowledgedManualIdsRef = useRef<Set<string>>(new Set());
  const [acknowledgedManualIds, setAcknowledgedManualIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const refreshGmail = useCallback(async (): Promise<GmailSyncState | null> => {
    try {
      const db = await getDatabase().catch(() => undefined);
      const [stored, prefEnabled, intervalHours, scheduleStatus] = await Promise.all([
        reconcileGmailSyncState(db),
        getEmailDetectionEnabled(),
        getGmailSyncIntervalHours(),
        getGmailScheduleStatus().catch(() => null),
      ]);
      if (!isMountedRef.current) return null;
      setEmailDetectionEnabledState(prefEnabled);
      setGmailSyncIntervalHoursState(intervalHours);

      const nativeLastCycleIso =
        scheduleStatus && scheduleStatus.lastCycleCompletedAtMs > 0
          ? new Date(scheduleStatus.lastCycleCompletedAtMs).toISOString()
          : null;
      const nativeNextScheduledIso =
        scheduleStatus && scheduleStatus.nextScheduledAtMs > 0
          ? new Date(scheduleStatus.nextScheduledAtMs).toISOString()
          : null;
      const nativeIsNewer =
        Boolean(nativeLastCycleIso) &&
        (!stored.lastCycleCompletedAt ||
          Date.parse(nativeLastCycleIso!) > Date.parse(stored.lastCycleCompletedAt));
      const mappedNativeOutcome =
        scheduleStatus?.lastCycleOutcome === 'success'
          ? 'completed'
          : scheduleStatus?.lastCycleOutcome === 'partial'
            ? 'partial'
            : scheduleStatus?.lastCycleOutcome === 'failed'
              ? 'failed'
              : scheduleStatus?.lastCycleOutcome === 'cancelled'
                ? 'cancelled'
                : null;
      const resolvedLastCycleAt = nativeIsNewer
        ? nativeLastCycleIso
        : (stored.lastCycleCompletedAt ?? null);
      const resolvedNextScheduledAt =
        nativeIsNewer || !stored.nextScheduledAt
          ? (nativeNextScheduledIso ?? stored.nextScheduledAt ?? null)
          : stored.nextScheduledAt;
      const resolvedLastCycleOutcome = nativeIsNewer
        ? (mappedNativeOutcome ?? stored.lastCycleOutcome ?? null)
        : (stored.lastCycleOutcome ?? null);

      let effectiveState: GmailSyncState = {
        ...stored,
        detectionEnabled: prefEnabled,
        syncIntervalHours: intervalHours,
        lastCycleCompletedAt: resolvedLastCycleAt,
        lastCycleOutcome: resolvedLastCycleOutcome,
        nextScheduledAt: resolvedNextScheduledAt,
        scheduleGeneration: scheduleStatus?.generation ?? stored.scheduleGeneration ?? 0,
      };

      // Persist newer native cycle timestamps and outcome back to SecureStore so JS never
      // regresses to a stale timestamp or hides a native-level failed cycle.
      if (nativeIsNewer) {
        effectiveState = await updateGmailSyncState((current) => {
          const currentMs = current.lastCycleCompletedAt
            ? Date.parse(current.lastCycleCompletedAt)
            : NaN;
          const nativeMs = nativeLastCycleIso ? Date.parse(nativeLastCycleIso) : NaN;
          if (Number.isFinite(currentMs) && Number.isFinite(nativeMs) && currentMs >= nativeMs) {
            return current;
          }
          const isAuthRequired =
            scheduleStatus?.lastCycleOutcome === 'auth_required' ||
            current.status === 'reconnect_required';
          const nextStatus = isAuthRequired
            ? 'reconnect_required'
            : isGmailSyncActiveStatus(current.status) || scheduleStatus?.isRunning
              ? current.status
              : mappedNativeOutcome === 'failed'
                ? 'failed'
                : current.status;
          const currentAttemptMs = current.lastAttemptAt ? Date.parse(current.lastAttemptAt) : NaN;
          const nextLastAttemptAt =
            mappedNativeOutcome === 'failed' &&
            nativeLastCycleIso &&
            (!Number.isFinite(currentAttemptMs) ||
              Date.parse(nativeLastCycleIso) > currentAttemptMs)
              ? nativeLastCycleIso
              : current.lastAttemptAt;
          return {
            ...current,
            lastCycleCompletedAt: nativeLastCycleIso,
            ...(mappedNativeOutcome ? { lastCycleOutcome: mappedNativeOutcome } : {}),
            ...(nextStatus !== current.status ? { status: nextStatus } : {}),
            ...(nextLastAttemptAt !== current.lastAttemptAt
              ? { lastAttemptAt: nextLastAttemptAt }
              : {}),
            ...(mappedNativeOutcome === 'failed' && !isAuthRequired
              ? { lastErrorCategory: current.lastErrorCategory ?? 'api' }
              : {}),
            ...(nativeNextScheduledIso ? { nextScheduledAt: nativeNextScheduledIso } : {}),
            ...(scheduleStatus?.generation !== undefined
              ? { scheduleGeneration: scheduleStatus.generation }
              : {}),
          };
        });
        effectiveState = {
          ...effectiveState,
          detectionEnabled: prefEnabled,
          syncIntervalHours: intervalHours,
        };
      }

      const nativeAuthRequired = scheduleStatus?.lastCycleOutcome === 'auth_required';
      if (nativeAuthRequired && effectiveState.status !== 'reconnect_required') {
        effectiveState = await updateGmailSyncState((current) => {
          if (!current.account || current.status === 'reconnect_required') return current;
          return {
            ...current,
            status: 'reconnect_required',
            lastErrorCategory: 'authentication',
            nextScheduledAt: null,
          };
        });
        effectiveState = {
          ...effectiveState,
          detectionEnabled: prefEnabled,
          syncIntervalHours: intervalHours,
        };
      }

      setGmailState(effectiveState);
      setGmailSyncing(
        gmailOperationCount.current > 0 ||
          Boolean(scheduleStatus?.isRunning) ||
          isGmailSyncActiveStatus(effectiveState.status),
      );
      if (effectiveState.status === 'completed' || effectiveState.status === 'idle') {
        setGmailUiError(null);
      }

      // Ensure native Gmail schedule is armed independently when enabled.
      if (isGmailSchedulerAvailable()) {
        const shouldEnable =
          Boolean(effectiveState.account) &&
          !nativeAuthRequired &&
          effectiveState.status !== 'reconnect_required' &&
          prefEnabled;
        const hasLiveScheduledWork =
          scheduleStatus?.scheduledState === 'ENQUEUED' ||
          scheduleStatus?.scheduledState === 'RUNNING' ||
          scheduleStatus?.scheduledState === 'BLOCKED';
        const nowMs = Date.now();
        const intervalMs = intervalHours * 60 * 60_000;
        const rawAnchorMs = resolvedLastCycleAt ? Date.parse(resolvedLastCycleAt) : NaN;
        const hasFutureAnchor = Number.isFinite(rawAnchorMs) && rawAnchorMs > nowMs;
        const hasFutureSkewedSchedule = Boolean(
          scheduleStatus && scheduleStatus.nextScheduledAtMs > nowMs + intervalMs,
        );
        if (!shouldEnable) {
          await cancelGmailSyncSchedule().catch(() => false);
        } else if (
          scheduleStatus &&
          (!scheduleStatus.enabled ||
            !hasLiveScheduledWork ||
            hasFutureAnchor ||
            hasFutureSkewedSchedule) &&
          !scheduleStatus.isRunning
        ) {
          const { nextTriggerMs, effectiveAnchorMs } = computeNextGmailCycleAtMs(
            Number.isFinite(rawAnchorMs) ? rawAnchorMs : null,
            intervalHours,
            nowMs,
          );
          const scheduled = await scheduleGmailSync(intervalHours, nextTriggerMs).catch(() => null);
          const triggerMs =
            scheduled && scheduled.triggerAtEpochMs > 0
              ? scheduled.triggerAtEpochMs
              : nextTriggerMs;
          const restoredNextScheduledIso = new Date(triggerMs).toISOString();
          const clampedLastCycleIso =
            hasFutureAnchor && effectiveAnchorMs !== null
              ? new Date(effectiveAnchorMs).toISOString()
              : null;
          effectiveState = await updateGmailSyncState((current) => {
            if (!current.account || current.status === 'reconnect_required') return current;
            return {
              ...current,
              nextScheduledAt: restoredNextScheduledIso,
              ...(clampedLastCycleIso ? { lastCycleCompletedAt: clampedLastCycleIso } : {}),
            };
          });
          effectiveState = {
            ...effectiveState,
            detectionEnabled: prefEnabled,
            syncIntervalHours: intervalHours,
          };
          if (isMountedRef.current) setGmailState(effectiveState);
        }
      }
      return effectiveState;
    } catch (cause) {
      if (isMountedRef.current) {
        setGmailUiError(cause instanceof Error ? cause.message : 'Could not load Gmail settings.');
      }
      return null;
    } finally {
      if (isMountedRef.current) setGmailLoading(false);
    }
  }, []);

  const setEmailDetectionEnabled = useCallback(async (enabled: boolean) => {
    await setEmailDetectionPreference(enabled);
    setEmailDetectionEnabledState(enabled);
    const intervalHours = await getGmailSyncIntervalHours();
    if (!enabled) {
      await cancelGmailSyncSchedule().catch(() => false);
      await cancelGmailBackgroundSync().catch(() => false);
    }
    let nextScheduledAtToPersist: string | null = null;
    const updated = await updateGmailSyncState((current) => {
      if (!current.account) {
        return {
          ...current,
          detectionEnabled: enabled,
          syncIntervalHours: intervalHours,
          ...(!enabled ? { nextScheduledAt: null } : {}),
        };
      }
      return {
        ...current,
        detectionEnabled: enabled,
        syncIntervalHours: intervalHours,
        ...(!enabled
          ? {
              nextScheduledAt: null,
              ...(isGmailSyncActiveStatus(current.status)
                ? {
                    status: 'cancelled' as const,
                    activeSyncId: null,
                    currentCycleId: null,
                    workRequestId: null,
                  }
                : {}),
            }
          : {}),
      };
    });
    if (enabled && updated.account && updated.status !== 'reconnect_required') {
      const nowMs = Date.now();
      const anchorMs = updated.lastCycleCompletedAt
        ? Date.parse(updated.lastCycleCompletedAt)
        : NaN;
      const { nextTriggerMs: targetMs } = computeNextGmailCycleAtMs(
        Number.isFinite(anchorMs) ? anchorMs : null,
        intervalHours,
        nowMs,
      );
      const scheduled = await scheduleGmailSync(intervalHours, targetMs).catch(() => null);
      const triggerMs =
        scheduled && scheduled.triggerAtEpochMs > 0 ? scheduled.triggerAtEpochMs : targetMs;
      nextScheduledAtToPersist = new Date(triggerMs).toISOString();
    }
    const finalState =
      enabled && nextScheduledAtToPersist
        ? await updateGmailSyncState((current) => {
            if (!current.account || current.status === 'reconnect_required') return current;
            return { ...current, nextScheduledAt: nextScheduledAtToPersist };
          })
        : updated;
    setGmailState(finalState);
    setGmailSyncing(isGmailSyncActiveStatus(finalState.status));
    setGmailUiError(null);
  }, []);

  const setGmailSyncIntervalHours = useCallback(async (hours: number) => {
    const normalized = await persistGmailSyncIntervalHours(hours);
    setGmailSyncIntervalHoursState(normalized);
    const prefEnabled = await getEmailDetectionEnabled();
    const nowMs = Date.now();
    const updated = await updateGmailSyncState((current) => {
      const anchorMs = current.lastCycleCompletedAt
        ? Date.parse(current.lastCycleCompletedAt)
        : NaN;
      const { nextTriggerMs: nextMs } = computeNextGmailCycleAtMs(
        Number.isFinite(anchorMs) ? anchorMs : null,
        normalized,
        nowMs,
      );
      return {
        ...current,
        detectionEnabled: prefEnabled,
        syncIntervalHours: normalized,
        ...(current.account && prefEnabled && current.status !== 'reconnect_required'
          ? { nextScheduledAt: new Date(nextMs).toISOString() }
          : {}),
      };
    });
    if (updated.account && prefEnabled && updated.status !== 'reconnect_required') {
      const anchorMs = updated.lastCycleCompletedAt
        ? Date.parse(updated.lastCycleCompletedAt)
        : NaN;
      const { nextTriggerMs: targetMs } = computeNextGmailCycleAtMs(
        Number.isFinite(anchorMs) ? anchorMs : null,
        normalized,
        nowMs,
      );
      await scheduleGmailSync(normalized, targetMs).catch(() => null);
    }
    setGmailState(updated);
    setGmailUiError(null);
  }, []);

  const runGmailSync = useCallback(
    async (mode: GmailSyncMode = 'automatic'): Promise<GmailSyncDispatchResult> => {
      if (!appUnlocked) {
        throw new Error('Unlock Khisafe before synchronizing Gmail.');
      }
      if (!oauthConfig) {
        const message = configurationError ?? 'Google OAuth is not configured for this build.';
        if (isMountedRef.current) setGmailUiError(message);
        throw new Error(message);
      }

      const db = await getDatabase();
      const reconciled = await reconcileGmailSyncState(db);
      if (!reconciled.account || !reconciled.connectionId) {
        throw new Error('Connect Gmail before synchronizing transaction emails.');
      }
      if (!(await getEmailDetectionEnabled())) {
        const message =
          'Enable Detect Email Transactions in Transaction Settings before syncing Gmail.';
        if (isMountedRef.current) setGmailUiError(message);
        throw new Error(message);
      }

      if (isGmailWorkManagerAvailable()) {
        if (isGmailSyncActiveStatus(reconciled.status)) {
          if (isMountedRef.current) {
            setGmailState(reconciled);
            setGmailSyncing(true);
            setGmailUiError(null);
          }
          return { queued: true, state: reconciled };
        }

        const queuedState = await updateGmailSyncState((current) => {
          if (!current.account || isGmailSyncActiveStatus(current.status)) {
            return current;
          }
          return {
            ...current,
            status: 'queued',
            activeSyncId: null,
            lastMode: mode,
            lastErrorCategory: null,
          };
        });
        if (isMountedRef.current) {
          setGmailState(queuedState);
          setGmailSyncing(true);
          setGmailUiError(null);
        }

        try {
          const enqueued = await enqueueGmailBackgroundSync(mode);
          const nextStatus = enqueued?.state === 'RUNNING' ? 'running' : 'queued';
          const enqueuedId = enqueued?.workRequestId ?? null;
          const updated = await updateGmailSyncState((current) => {
            if (!current.account) return current;
            const alreadyCompleted =
              Boolean(enqueuedId) &&
              current.lastResult?.workRequestId === enqueuedId &&
              !isGmailSyncActiveStatus(current.status);
            const alreadyAcknowledged =
              Boolean(enqueuedId) && current.lastShownManualResultId === enqueuedId;
            return {
              ...current,
              ...(alreadyCompleted ? {} : { status: nextStatus, lastMode: mode }),
              workRequestId: enqueuedId ?? current.workRequestId ?? null,
              ...(mode === 'manual' && enqueuedId && !alreadyAcknowledged
                ? { pendingManualWorkRequestId: enqueuedId }
                : {}),
            };
          });
          if (isMountedRef.current) {
            setGmailState(updated);
            setGmailSyncing(isGmailSyncActiveStatus(updated.status));
          }
          return { queued: true, state: updated };
        } catch (cause) {
          const failedState = await updateGmailSyncState((current) => {
            if (!current.account || current.status === 'running') {
              return current;
            }
            return {
              ...current,
              status: 'failed',
              activeSyncId: null,
              lastErrorCategory: 'state',
            };
          }).catch(() => ({
            ...reconciled,
            status: 'failed' as const,
            activeSyncId: null,
            lastErrorCategory: 'state' as const,
          }));
          if (isMountedRef.current) {
            setGmailState(failedState);
            setGmailSyncing(isGmailSyncActiveStatus(failedState.status));
            setGmailUiError(
              cause instanceof Error ? cause.message : 'Could not schedule Gmail sync.',
            );
          }
          throw cause;
        }
      }

      gmailOperationCount.current += 1;
      if (isMountedRef.current) {
        setGmailSyncing(true);
        setGmailUiError(null);
      }
      try {
        const result = await synchronizeGmailTransactions(db, oauthConfig, mode);
        const latestState = await getGmailSyncState();
        if (isMountedRef.current) setGmailState(latestState);
        return result;
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : 'Gmail synchronization failed.';
        try {
          const latestState = await getGmailSyncState();
          if (isMountedRef.current) setGmailState(latestState);
        } catch {
          // Ignore secondary state refresh failures.
        }
        if (isMountedRef.current) setGmailUiError(message);
        throw cause;
      } finally {
        gmailOperationCount.current = Math.max(0, gmailOperationCount.current - 1);
        if (isMountedRef.current) setGmailSyncing(gmailOperationCount.current > 0);
      }
    },
    [appUnlocked, configurationError, oauthConfig],
  );

  // Independently react to shared Google auth events.
  useEffect(() => {
    if (!googleAuth) return;
    const unsubConnected = googleAuth.onConnected(async ({ account, grantedScopes }) => {
      const hasGmailScope = grantedScopes.includes(GOOGLE_GMAIL_READONLY_SCOPE);
      const savedEmailDetection = await getEmailDetectionEnabled();
      const intervalHours = await getGmailSyncIntervalHours();
      const storedAccountCheckpoint = await getAccountGmailCheckpoint(account.id);
      const updatedGmail = await updateGmailSyncState((current) => {
        const isSameAccount = current.account?.id === account.id;
        const base = isSameAccount ? current : DEFAULT_GMAIL_SYNC_STATE;
        const resolvedCheckpointAt =
          base.checkpointAt ?? storedAccountCheckpoint?.checkpointAt ?? null;
        const resolvedLastSuccessfulAt =
          base.lastSuccessfulAt ?? storedAccountCheckpoint?.lastSuccessfulAt ?? null;
        const resolvedLastCycleCompletedAt =
          base.lastCycleCompletedAt ?? storedAccountCheckpoint?.lastCycleCompletedAt ?? null;
        return {
          ...base,
          account,
          connectionId: isSameAccount && current.connectionId ? current.connectionId : createId(),
          activeSyncId: null,
          checkpointAt: resolvedCheckpointAt,
          lastSuccessfulAt: resolvedLastSuccessfulAt,
          lastCycleCompletedAt: resolvedLastCycleCompletedAt,
          status: hasGmailScope ? 'idle' : 'reconnect_required',
          lastErrorCategory: hasGmailScope ? null : 'authentication',
          detectionEnabled: savedEmailDetection,
          syncIntervalHours: intervalHours,
        };
      });
      await saveAccountGmailCheckpoint(account.id, {
        checkpointAt: updatedGmail.checkpointAt,
        lastSuccessfulAt: updatedGmail.lastSuccessfulAt,
        lastCycleCompletedAt: updatedGmail.lastCycleCompletedAt ?? null,
      });
      let nextScheduledAt = updatedGmail.nextScheduledAt ?? null;
      if (isGmailSchedulerAvailable()) {
        if (!hasGmailScope || !savedEmailDetection) {
          await cancelGmailSyncSchedule().catch(() => false);
          nextScheduledAt = null;
        } else {
          const scheduleStatus = await getGmailScheduleStatus().catch(() => null);
          if (scheduleStatus && !scheduleStatus.enabled && !scheduleStatus.isRunning) {
            const nowMs = Date.now();
            const anchorMs = updatedGmail.lastCycleCompletedAt
              ? Date.parse(updatedGmail.lastCycleCompletedAt)
              : NaN;
            const { nextTriggerMs: targetMs } = computeNextGmailCycleAtMs(
              Number.isFinite(anchorMs) ? anchorMs : null,
              intervalHours,
              nowMs,
            );
            const scheduled = await scheduleGmailSync(intervalHours, targetMs).catch(() => null);
            const triggerMs =
              scheduled && scheduled.triggerAtEpochMs > 0 ? scheduled.triggerAtEpochMs : targetMs;
            nextScheduledAt = new Date(triggerMs).toISOString();
          } else if (scheduleStatus && scheduleStatus.nextScheduledAtMs > 0) {
            nextScheduledAt = new Date(scheduleStatus.nextScheduledAtMs).toISOString();
          } else if (!nextScheduledAt && !updatedGmail.lastCycleCompletedAt) {
            nextScheduledAt = new Date(Date.now() + intervalHours * 60 * 60_000).toISOString();
          }
        }
      } else if (
        hasGmailScope &&
        savedEmailDetection &&
        !nextScheduledAt &&
        !updatedGmail.lastCycleCompletedAt
      ) {
        nextScheduledAt = new Date(Date.now() + intervalHours * 60 * 60_000).toISOString();
      }
      const finalGmail =
        nextScheduledAt !== (updatedGmail.nextScheduledAt ?? null)
          ? await updateGmailSyncState((current) => {
              if (!current.account || current.account.id !== account.id) return current;
              return { ...current, nextScheduledAt };
            })
          : updatedGmail;
      if (isMountedRef.current) {
        setGmailState(finalGmail);
        setGmailUiError(
          hasGmailScope
            ? null
            : 'Gmail read-only permission was not granted. Reconnect Google to enable email detection.',
        );
      }
    });

    const unsubDisconnected = googleAuth.onDisconnected(async () => {
      await cancelGmailSyncSchedule().catch(() => false);
      await cancelGmailBackgroundSync().catch(() => false);
      let previousConnectionId: string | null = null;
      try {
        previousConnectionId = (await getGmailSyncState()).connectionId;
      } catch {
        previousConnectionId = gmailState.connectionId;
      }
      await clearGmailSyncState();
      if (previousConnectionId) {
        try {
          const db = await getDatabase();
          await db.run('DELETE FROM gmail_message_retry_state WHERE connection_id = ?', [
            previousConnectionId,
          ]);
        } catch {
          // Ignore disconnect runtime state cleanup failures.
        }
      }
      if (isMountedRef.current) {
        setGmailState({ ...DEFAULT_GMAIL_SYNC_STATE });
        setGmailSyncing(false);
        setGmailUiError(null);
      }
    });

    const unsubInvalidGrant = googleAuth.onInvalidGrant(async () => {
      const updated = await updateGmailSyncState((current) => {
        if (!current.account || current.status === 'reconnect_required') return current;
        return {
          ...current,
          status: 'reconnect_required',
          lastErrorCategory: 'authentication',
          nextScheduledAt: null,
        };
      }).catch(() => null);
      await cancelGmailSyncSchedule().catch(() => false);
      if (isMountedRef.current) {
        if (updated) setGmailState(updated);
        setGmailUiError(
          'Google Account authorization is no longer valid. Reconnect Google Account to continue.',
        );
      }
    });

    return () => {
      unsubConnected();
      unsubDisconnected();
      unsubInvalidGrant();
    };
  }, [gmailState.connectionId, googleAuth]);

  useEffect(() => {
    if (!appUnlocked) return;
    return subscribeGmailWorkState((event) => {
      if (!isMountedRef.current) return;
      if (event.state === 'RUNNING') {
        setGmailSyncing(true);
        setGmailState((current) => ({
          ...current,
          status: 'running',
          workRequestId: event.workRequestId ?? current.workRequestId ?? null,
          lastMode: event.mode ?? current.lastMode ?? null,
        }));
      } else if (event.state === 'ENQUEUED' || event.state === 'BLOCKED') {
        setGmailSyncing(true);
        setGmailState((current) => ({
          ...current,
          status: 'queued',
          workRequestId: event.workRequestId ?? current.workRequestId ?? null,
          lastMode: event.mode ?? current.lastMode ?? null,
        }));
      } else {
        void refreshGmail();
      }
    });
  }, [appUnlocked, refreshGmail]);

  // Initial overdue check on unlock.
  useEffect(() => {
    if (!appUnlocked) return;
    void refreshGmail()
      .then(async (reconciled) => {
        if (!appUnlocked || !reconciled) return;
        if (oauthConfig && isGmailSyncDue(reconciled)) {
          await runGmailSync('automatic');
        }
      })
      .catch((cause: unknown) => {
        if (isMountedRef.current) {
          setGmailUiError(cause instanceof Error ? cause.message : 'Gmail synchronization failed.');
        }
      });
  }, [appUnlocked, oauthConfig, refreshGmail, runGmailSync]);

  // Independent Gmail AppState listener.
  useEffect(() => {
    if (!appUnlocked) return;
    const subscription = AppState.addEventListener('change', (state: AppStateStatus) => {
      if (state !== 'active') return;
      void refreshGmail()
        .then(async (reconciled) => {
          if (!appUnlocked || !reconciled) return;
          if (oauthConfig && isGmailSyncDue(reconciled)) {
            await runGmailSync('automatic');
          }
        })
        .catch((cause: unknown) => {
          if (isMountedRef.current) {
            setGmailUiError(
              cause instanceof Error ? cause.message : 'Gmail synchronization failed.',
            );
          }
        });
    });
    return () => subscription.remove();
  }, [appUnlocked, oauthConfig, refreshGmail, runGmailSync]);

  const pendingManualResult = useMemo<GmailSyncSummary | null>(() => {
    const queue = gmailState.pendingManualResults ?? [];
    for (const item of queue) {
      if (!item.workRequestId) continue;
      if (acknowledgedManualIds.has(item.workRequestId)) continue;
      if (gmailState.lastShownManualResultId === item.workRequestId) continue;
      return item;
    }
    return null;
  }, [acknowledgedManualIds, gmailState.lastShownManualResultId, gmailState.pendingManualResults]);

  const acknowledgeManualResult = useCallback((resultId: string | null) => {
    if (!resultId || acknowledgedManualIdsRef.current.has(resultId)) return;
    acknowledgedManualIdsRef.current.add(resultId);
    setAcknowledgedManualIds((prev) => {
      if (prev.has(resultId)) return prev;
      const next = new Set(prev);
      next.add(resultId);
      return next;
    });
    void dismissGmailSyncNotification();
    void updateGmailSyncState((stored) => {
      if (!stored.account) return stored;
      const remaining = (stored.pendingManualResults ?? []).filter(
        (item) => item.workRequestId !== resultId,
      );
      return {
        ...stored,
        pendingManualResults: remaining,
        pendingManualWorkRequestId:
          stored.pendingManualWorkRequestId === resultId ? null : stored.pendingManualWorkRequestId,
        lastShownManualResultId: resultId,
      };
    })
      .then((updated) => {
        if (isMountedRef.current) setGmailState(updated);
      })
      .catch((cause) => {
        acknowledgedManualIdsRef.current.delete(resultId);
        if (isMountedRef.current) {
          setAcknowledgedManualIds((prev) => {
            if (!prev.has(resultId)) return prev;
            const next = new Set(prev);
            next.delete(resultId);
            return next;
          });
          setGmailUiError(
            cause instanceof Error
              ? `Could not record sync summary acknowledgement: ${cause.message}`
              : 'Could not record sync summary acknowledgement.',
          );
        }
      });
  }, []);

  const refresh = useCallback(async () => {
    await refreshGmail();
  }, [refreshGmail]);

  const controller = useMemo<GoogleGmailController>(
    () => ({
      state: gmailState,
      loading: gmailLoading,
      syncing: gmailSyncing,
      detectionEnabled: emailDetectionEnabled,
      syncIntervalHours: gmailSyncIntervalHours,
      uiError: gmailUiError,
      pendingManualResult,
      acknowledgeManualResult,
      setDetectionEnabled: setEmailDetectionEnabled,
      setSyncIntervalHours: setGmailSyncIntervalHours,
      syncNow: runGmailSync,
      refresh,
    }),
    [
      gmailState,
      gmailLoading,
      gmailSyncing,
      emailDetectionEnabled,
      gmailSyncIntervalHours,
      gmailUiError,
      pendingManualResult,
      acknowledgeManualResult,
      setEmailDetectionEnabled,
      setGmailSyncIntervalHours,
      runGmailSync,
      refresh,
    ],
  );

  return <GoogleGmailContext.Provider value={controller}>{children}</GoogleGmailContext.Provider>;
}
