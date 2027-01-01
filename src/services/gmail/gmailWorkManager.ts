import { NativeEventEmitter, NativeModules, Platform } from 'react-native';

export type GmailWorkStateName =
  'ENQUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'BLOCKED' | 'CANCELLED';

export type GmailWorkOutcome = 'success' | 'partial' | 'failed' | 'cancelled' | 'auth_required';

export type GmailWorkEnqueueResult = {
  workRequestId: string;
  state: GmailWorkStateName;
  mode: 'manual' | 'automatic';
};

export type GmailScheduleResult = {
  workRequestId: string | null;
  state: GmailWorkStateName;
  intervalHours?: number;
  triggerAtEpochMs: number;
};

export type GmailScheduleStatus = {
  enabled: boolean;
  intervalHours: number;
  generation: number;
  lastCycleCompletedAtMs: number;
  lastCycleOutcome: string | null;
  nextScheduledAtMs: number;
  activeCycleId: string | null;
  isRunning: boolean;
  scheduledWorkRequestId: string | null;
  scheduledState: GmailWorkStateName | null;
  immediateWorkRequestId: string | null;
  immediateState: GmailWorkStateName | null;
};

export type GmailWorkStatus = {
  exists: boolean;
  isRunning: boolean;
  workRequestId: string | null;
  state: GmailWorkStateName | null;
  runAttemptCount: number;
  mode: 'manual' | 'automatic' | null;
  lastCycleCompletedAtMs: number;
  nextScheduledAtMs: number;
  activeCycleId: string | null;
  scheduledState: GmailWorkStateName | null;
  scheduledWorkRequestId: string | null;
};

export type GmailWorkStateEvent = {
  workRequestId: string | null;
  state: GmailWorkStateName;
  mode: 'manual' | 'automatic' | null;
  cycleId: string | null;
};

type NativeGmailSyncModule = {
  enqueueSync(mode: 'manual' | 'automatic'): Promise<GmailWorkEnqueueResult>;
  scheduleGmailSync(intervalHours: number, triggerAtEpochMs: number): Promise<GmailScheduleResult>;
  rescheduleGmailSync(triggerAtEpochMs: number): Promise<GmailScheduleResult>;
  cancelGmailSyncSchedule(): Promise<boolean>;
  getGmailScheduleStatus(): Promise<GmailScheduleStatus>;
  getSyncWorkStatus(): Promise<GmailWorkStatus>;
  cancelSync(): Promise<boolean>;
  reportTaskResult(
    workRequestId: string,
    outcome: GmailWorkOutcome,
    completedAtMs: number,
    disableSchedule: boolean,
  ): Promise<boolean>;
};

const EVENT_STATE_CHANGED = 'KhisafeGmailSyncStateChanged';

function getNativeModule(): NativeGmailSyncModule | null {
  if (Platform.OS !== 'android') return null;
  const mod = NativeModules?.KhisafeGmailSyncModule as NativeGmailSyncModule | undefined;
  if (!mod || typeof mod.enqueueSync !== 'function') return null;
  return mod;
}

export function isGmailWorkManagerAvailable(): boolean {
  return getNativeModule() !== null;
}

export function isGmailSchedulerAvailable(): boolean {
  const mod = getNativeModule();
  return (
    mod !== null &&
    typeof mod.scheduleGmailSync === 'function' &&
    typeof mod.cancelGmailSyncSchedule === 'function'
  );
}

export async function enqueueGmailBackgroundSync(
  mode: 'manual' | 'automatic',
): Promise<GmailWorkEnqueueResult | null> {
  const mod = getNativeModule();
  if (!mod) return null;
  return mod.enqueueSync(mode);
}

export async function scheduleGmailSync(
  intervalHours: number,
  triggerAtEpochMs: number,
): Promise<GmailScheduleResult | null> {
  const mod = getNativeModule();
  if (!mod || typeof mod.scheduleGmailSync !== 'function') return null;
  return mod.scheduleGmailSync(intervalHours, triggerAtEpochMs);
}

export async function rescheduleGmailSync(
  triggerAtEpochMs: number,
): Promise<GmailScheduleResult | null> {
  const mod = getNativeModule();
  if (!mod || typeof mod.rescheduleGmailSync !== 'function') return null;
  return mod.rescheduleGmailSync(triggerAtEpochMs);
}

export async function cancelGmailSyncSchedule(): Promise<boolean> {
  const mod = getNativeModule();
  if (!mod || typeof mod.cancelGmailSyncSchedule !== 'function') return false;
  return mod.cancelGmailSyncSchedule();
}

export async function getGmailScheduleStatus(): Promise<GmailScheduleStatus | null> {
  const mod = getNativeModule();
  if (!mod || typeof mod.getGmailScheduleStatus !== 'function') return null;
  return mod.getGmailScheduleStatus();
}

export async function getGmailSyncWorkStatus(): Promise<GmailWorkStatus | null> {
  const mod = getNativeModule();
  if (!mod) return null;
  return mod.getSyncWorkStatus();
}

export async function cancelGmailBackgroundSync(): Promise<boolean> {
  const mod = getNativeModule();
  if (!mod) return false;
  return mod.cancelSync();
}

export async function reportGmailTaskResult(
  workRequestId: string,
  outcome: GmailWorkOutcome,
  completedAtMs: number = Date.now(),
  disableSchedule: boolean = outcome === 'auth_required',
): Promise<void> {
  const mod = getNativeModule();
  if (!mod || !workRequestId) return;
  await mod.reportTaskResult(workRequestId, outcome, completedAtMs, disableSchedule);
}

function isGmailWorkStateName(value: unknown): value is GmailWorkStateName {
  return (
    value === 'ENQUEUED' ||
    value === 'RUNNING' ||
    value === 'SUCCEEDED' ||
    value === 'FAILED' ||
    value === 'BLOCKED' ||
    value === 'CANCELLED'
  );
}

function parseGmailWorkStateEvent(raw: unknown): GmailWorkStateEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  if (!isGmailWorkStateName(record.state)) return null;
  const workRequestId = typeof record.workRequestId === 'string' ? record.workRequestId : null;
  const mode = record.mode === 'manual' || record.mode === 'automatic' ? record.mode : null;
  const cycleId = typeof record.cycleId === 'string' ? record.cycleId : null;
  return { workRequestId, state: record.state, mode, cycleId };
}

export function subscribeGmailWorkState(
  listener: (event: GmailWorkStateEvent) => void,
): () => void {
  const mod = getNativeModule();
  if (!mod) return () => {};
  const emitter = new NativeEventEmitter(NativeModules.KhisafeGmailSyncModule);
  const subscription = emitter.addListener(EVENT_STATE_CHANGED, (rawEvent: unknown) => {
    const event = parseGmailWorkStateEvent(rawEvent);
    if (event) listener(event);
  });
  return () => {
    subscription.remove();
  };
}
