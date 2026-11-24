import { NativeModules, Platform } from 'react-native';

type NativeSmsDatabaseModule = {
  markDatabaseNotReady: () => Promise<void>;
  markDatabaseReady: (schemaVersion: number, smsDetectionEnabled: boolean) => Promise<void>;
  setSmsDetectionEnabled: (enabled: boolean) => Promise<void>;
  replayDeferredSms: () => Promise<void>;
  clearDeferredSmsQueue: () => Promise<void>;
};

export async function initializeWithReadiness<T>(
  markNotReady: () => Promise<void>,
  initialize: () => Promise<T>,
  markReady: (value: T) => Promise<void>,
): Promise<T> {
  await markNotReady();
  const value = await initialize();
  await markReady(value);
  return value;
}

export async function markSmsDatabaseNotReady(): Promise<void> {
  if (Platform.OS !== 'android') return;
  await getNativeSmsDatabaseModule().markDatabaseNotReady();
}

export async function markSmsDatabaseReady(
  schemaVersion: number,
  smsDetectionEnabled: boolean,
): Promise<void> {
  if (Platform.OS !== 'android') return;
  await getNativeSmsDatabaseModule().markDatabaseReady(schemaVersion, smsDetectionEnabled);
}

export async function updateNativeSmsDetectionEnabled(enabled: boolean): Promise<void> {
  if (Platform.OS !== 'android') return;
  await getNativeSmsDatabaseModule().setSmsDetectionEnabled(enabled);
}

export async function requestDeferredSmsReplay(): Promise<void> {
  if (Platform.OS !== 'android') return;
  await getNativeSmsDatabaseModule().replayDeferredSms();
}

export async function clearDeferredSmsQueue(): Promise<void> {
  if (Platform.OS !== 'android') return;
  await getNativeSmsDatabaseModule().clearDeferredSmsQueue();
}

function getNativeSmsDatabaseModule(): NativeSmsDatabaseModule {
  const module = (NativeModules.KhisafeSmsModule ?? NativeModules.KhisafeSmsModule) as
    Partial<NativeSmsDatabaseModule> | undefined;
  if (
    !module ||
    typeof module.markDatabaseNotReady !== 'function' ||
    typeof module.markDatabaseReady !== 'function' ||
    typeof module.setSmsDetectionEnabled !== 'function' ||
    typeof module.replayDeferredSms !== 'function' ||
    typeof module.clearDeferredSmsQueue !== 'function'
  ) {
    throw new Error('The native SMS database readiness module is unavailable');
  }
  return module as NativeSmsDatabaseModule;
}
