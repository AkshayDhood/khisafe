import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';
import { setSetting } from '../database/repositories/settings';
import { getDatabase } from '../database/connection/expoClient';

const LOCK_KEY = 'biometric_lock_enabled';

export type BiometricStatus = {
  hardwareAvailable: boolean;
  enrolled: boolean;
  enabled: boolean;
};

export async function getBiometricStatus(): Promise<BiometricStatus> {
  const hardwareAvailable = await LocalAuthentication.hasHardwareAsync();
  const enrolled = hardwareAvailable ? await LocalAuthentication.isEnrolledAsync() : false;
  const stored = await SecureStore.getItemAsync(LOCK_KEY);
  const enabled = stored === '1' && hardwareAvailable && enrolled;
  return { hardwareAvailable, enrolled, enabled };
}

export async function setBiometricLockEnabled(enabled: boolean): Promise<void> {
  if (enabled) {
    const status = await getBiometricStatus();
    if (!status.hardwareAvailable || !status.enrolled) {
      throw new Error('Biometric authentication is not available on this device');
    }
    const result = await LocalAuthentication.authenticateAsync({
      promptMessage: 'Enable app lock',
      cancelLabel: 'Cancel',
      disableDeviceFallback: false,
    });
    if (!result.success) {
      throw new Error('Authentication was cancelled');
    }
    await SecureStore.setItemAsync(LOCK_KEY, '1');
    await syncNativeBiometricLockSetting(true);
    return;
  }
  await SecureStore.setItemAsync(LOCK_KEY, '0');
  await syncNativeBiometricLockSetting(false);
}

async function syncNativeBiometricLockSetting(enabled: boolean): Promise<void> {
  const db = await getDatabase();
  await setSetting(db, 'biometric_lock_enabled', enabled ? '1' : '0');
}

export async function authenticateUnlock(): Promise<boolean> {
  const status = await getBiometricStatus();
  if (!status.enabled) {
    return true;
  }
  const result = await LocalAuthentication.authenticateAsync({
    promptMessage: 'Unlock Khisafe',
    cancelLabel: 'Cancel',
    disableDeviceFallback: false,
  });
  return result.success;
}
