import { NativeEventEmitter, NativeModules, Platform } from 'react-native';

export type DriveBackupWorkStateName =
  | 'ENQUEUED'
  | 'RUNNING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'BLOCKED'
  | 'CANCELLED';

export type DriveBackupWorkOutcome =
  | 'success'
  | 'retry_1m'
  | 'retry_2m'
  | 'wait_network'
  | 'busy'
  | 'failed'
  | 'cancelled';

export type DriveBackupNotificationState =
  | 'running'
  | 'completed'
  | 'failed'
  | 'account_disconnected';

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
  scheduledState: DriveBackupWorkStateName | null;
  scheduledWorkRequestId: string | null;
};

export type DriveBackupWorkStateEvent = {
  workRequestId: string | null;
  state: DriveBackupWorkStateName;
  source: 'automatic' | null;
  triggerKind: 'scheduled' | 'retry' | null;
};

type NativeDriveBackupModule = {
  scheduleNextBackup(triggerAtEpochMs: number): Promise<DriveBackupWorkScheduleResult>;
  cancelScheduledBackup(): Promise<boolean>;
  getBackupWorkStatus(): Promise<DriveBackupWorkStatus>;
  reportTaskResult(workRequestId: string, outcome: DriveBackupWorkOutcome): Promise<boolean>;
  showNotification(state: DriveBackupNotificationState, force: boolean): Promise<boolean>;
};

const EVENT_STATE_CHANGED = 'KhisafeDriveBackupStateChanged';

function getNativeModule(): NativeDriveBackupModule | null {
  if (Platform.OS !== 'android') return null;
  const mod = NativeModules?.KhisafeDriveBackupModule as NativeDriveBackupModule | undefined;
  if (!mod || typeof mod.scheduleNextBackup !== 'function') return null;
  return mod;
}

export function isDriveBackupWorkManagerAvailable(): boolean {
  return getNativeModule() !== null;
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

export async function reportDriveBackupTaskResult(
  workRequestId: string,
  outcome: DriveBackupWorkOutcome,
): Promise<void> {
  const mod = getNativeModule();
  if (!mod || !workRequestId) return;
  await mod.reportTaskResult(workRequestId, outcome);
}

export async function showDriveBackupNotification(
  state: DriveBackupNotificationState,
  force = false,
): Promise<void> {
  const mod = getNativeModule();
  if (!mod || typeof mod.showNotification !== 'function') return;
  await mod.showNotification(state, force).catch(() => false);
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
  const source = record.source === 'automatic' ? 'automatic' : null;
  const triggerKind =
    record.triggerKind === 'scheduled' || record.triggerKind === 'retry'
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
