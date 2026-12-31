import { NativeEventEmitter, NativeModules, Platform } from 'react-native';

export type GmailWorkStateName =
  'ENQUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'BLOCKED' | 'CANCELLED';

export type GmailWorkOutcome = 'success' | 'retry' | 'failed' | 'cancelled';

export type GmailWorkEnqueueResult = {
  workRequestId: string;
  state: GmailWorkStateName;
  mode: 'manual' | 'automatic';
};

export type GmailWorkStatus = {
  exists: boolean;
  workRequestId: string | null;
  state: GmailWorkStateName | null;
  runAttemptCount: number;
  mode: 'manual' | 'automatic' | null;
};

export type GmailWorkStateEvent = {
  workRequestId: string | null;
  state: GmailWorkStateName;
  mode: 'manual' | 'automatic' | null;
};

type NativeGmailSyncModule = {
  enqueueSync(mode: 'manual' | 'automatic'): Promise<GmailWorkEnqueueResult>;
  getSyncWorkStatus(): Promise<GmailWorkStatus>;
  cancelSync(): Promise<boolean>;
  reportTaskResult(workRequestId: string, outcome: GmailWorkOutcome): Promise<boolean>;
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

export async function enqueueGmailBackgroundSync(
  mode: 'manual' | 'automatic',
): Promise<GmailWorkEnqueueResult | null> {
  const mod = getNativeModule();
  if (!mod) return null;
  return mod.enqueueSync(mode);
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
): Promise<void> {
  const mod = getNativeModule();
  if (!mod || !workRequestId) return;
  await mod.reportTaskResult(workRequestId, outcome);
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
  return { workRequestId, state: record.state, mode };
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
