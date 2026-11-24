import { NativeEventEmitter, NativeModules, Platform } from 'react-native';
import {
  subscribePendingSmsChanges,
  type PendingSmsRefreshSubscription,
} from '../features/sms-import/utils/smsReviewNavigation';

export function subscribeToPendingSmsChanges(listener: () => void): PendingSmsRefreshSubscription {
  if (Platform.OS !== 'android') return { remove: () => undefined };
  return subscribePendingSmsChanges(
    NativeModules.KhisafeSmsModule ?? NativeModules.KhisafeSmsModule ?? null,
    (nativeModule) => new NativeEventEmitter(nativeModule as never),
    listener,
  );
}
