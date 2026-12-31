import { NativeEventEmitter, NativeModules, Platform } from 'react-native';

export type DriveBackupWorkStateName =
  'ENQUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'BLOCKED' | 'CANCELLED';

export type DriveBackupWorkOutcome = 'success' | 'retry' | 'failed' | 'cancelled';

export type DriveBackupWorkEnqueueResult = {
  workRequestId: string;
  state: DriveBackupWorkStateName;
  source: 'manual' | 'automatic';
};

export type DriveBackupWorkScheduleResult = {
  workRequestId: string;
  state: DriveBackupWorkStateName;
  triggerAtEpochMs: number;
};

export type DriveBackupWorkStatus = {
  running: boolean;
  exists: boolean;
  workRequestId: string | null;
  state: DriveBackupWorkStateName | null;
  runAttemptCount: number;
  source: 'manual' | 'automatic' | null;
  scheduledState: DriveBackupWorkStateName | null;
  scheduledWorkRequestId: string | null;
};

export type DriveBackupWorkStateEvent = {
  workRequestId: string | null;
  state: DriveBackupWorkStateName;
  source: 'manual' | 'automatic' | null;
  triggerKind: 'immediate' | 'scheduled' | null;
};

type NativeDriveBackupModule = {
  enqueueBackup(source: 'manual' | 'automatic'): Promise<DriveBackupWorkEnqueueResult>;
  scheduleNextBackup(triggerAtEpochMs: number): Promise<DriveBackupWorkScheduleResult>;
  cancelScheduledBackup(): Promise<boolean>;
  getBackupWorkStatus(): Promise<DriveBackupWorkStatus>;
  cancelBackup(): Promise<boolean>;
  reportTaskResult(workRequestId: string, outcome: DriveBackupWorkOutcome): Promise<boolean>;
};

const EVENT_STATE_CHANGED = 'KhisafeDriveBackupStateChanged';

function getNativeModule(): NativeDriveBackupModule | null {
  if (Platform.OS !== 'android') return null;
  const mod = NativeModules?.KhisafeDriveBackupModule as NativeDriveBackupModule | undefined;
  if (!mod || typeof mod.enqueueBackup !== 'function') return null;
  return mod;
}

export function isDriveBackupWorkManagerAvailable(): boolean {
  return getNativeModule() !== null;
}

export async function enqueueDriveBackgroundBackup(
  source: 'manual' | 'automatic',
): Promise<DriveBackupWorkEnqueueResult | null> {
  const mod = getNativeModule();
  if (!mod) return null;
  return mod.enqueueBackup(source);
}

export async function scheduleDriveBackgroundBackup(
  triggerAtEpochMs: number,
): Promise<DriveBackupWorkScheduleResult | null> {
  const mod = getNativeModule();
  if (!mod) return null;
  return mod.scheduleNextBackup(triggerAtEpochMs);
}

export async function cancelScheduledDriveBackgroundBackup(): Promise<boolean> {
  const mod = getNativeModule();
  if (!mod) return false;
  return mod.cancelScheduledBackup();
}

export async function getDriveBackupWorkStatus(): Promise<DriveBackupWorkStatus | null> {
  const mod = getNativeModule();
  if (!mod) return null;
  return mod.getBackupWorkStatus();
}

export async function cancelDriveBackgroundBackup(): Promise<boolean> {
  const mod = getNativeModule();
  if (!mod) return false;
  return mod.cancelBackup();
}

export async function reportDriveBackupTaskResult(
  workRequestId: string,
  outcome: DriveBackupWorkOutcome,
): Promise<void> {
  const mod = getNativeModule();
  if (!mod || !workRequestId) return;
  await mod.reportTaskResult(workRequestId, outcome);
}

function isDriveBackupWorkStateName(value: unknown): value is DriveBackupWorkStateName {
  return (
    value === 'ENQUEUED' ||
    value === 'RUNNING' ||
    value === 'SUCCEEDED' ||
    value === 'FAILED' ||
    value === 'BLOCKED' ||
    value === 'CANCELLED'
  );
}

function parseDriveBackupWorkStateEvent(raw: unknown): DriveBackupWorkStateEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  if (!isDriveBackupWorkStateName(record.state)) return null;
  const workRequestId = typeof record.workRequestId === 'string' ? record.workRequestId : null;
  const source = record.source === 'manual' || record.source === 'automatic' ? record.source : null;
  const triggerKind =
    record.triggerKind === 'immediate' || record.triggerKind === 'scheduled'
      ? record.triggerKind
      : null;
  return { workRequestId, state: record.state, source, triggerKind };
}

export function subscribeDriveBackupWorkState(
  listener: (event: DriveBackupWorkStateEvent) => void,
): () => void {
  const mod = getNativeModule();
  if (!mod) return () => {};
  const emitter = new NativeEventEmitter(NativeModules.KhisafeDriveBackupModule);
  const subscription = emitter.addListener(EVENT_STATE_CHANGED, (rawEvent: unknown) => {
    const event = parseDriveBackupWorkStateEvent(rawEvent);
    if (event) listener(event);
  });
  return () => {
    subscription.remove();
  };
}
