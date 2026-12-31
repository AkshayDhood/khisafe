import * as LocalAuthentication from 'expo-local-authentication';
import Constants from 'expo-constants';
import { NativeModules, Platform } from 'react-native';

export type DeviceAuthenticationRequirement = 'required' | 'not_required' | 'unknown';

export class AuthenticationStatusUnavailableError extends Error {
  constructor() {
    super('Could not verify device security. Khisafe remains locked; try again.');
    this.name = 'AuthenticationStatusUnavailableError';
  }
}

function getAppEnv(): string {
  const extraEnv = Constants.expoConfig?.extra?.appEnv;
  if (typeof extraEnv === 'string' && extraEnv.trim()) {
    return extraEnv.trim().toLowerCase();
  }
  const manifest = Constants.manifest as Record<string, any> | undefined;
  const manifestEnv = manifest?.extra?.appEnv;
  if (typeof manifestEnv === 'string' && manifestEnv.trim()) {
    return manifestEnv.trim().toLowerCase();
  }
  return 'production';
}

export function isDevelopmentEnv(): boolean {
  return getAppEnv() === 'development';
}

/**
 * Checks whether device authentication is required.
 * - In development: authentication is disabled.
 * - In production: enabled if device has a secure screen lock.
 * - If device has no secure lock: disabled in every environment.
 */
export async function isDeviceAuthenticationRequired(): Promise<DeviceAuthenticationRequirement> {
  if (isDevelopmentEnv()) return 'not_required';

  const authModule = NativeModules?.KhisafeAuthModule;
  if (Platform.OS === 'android') {
    if (typeof authModule?.isAuthenticationRequired !== 'function') {
      return 'unknown';
    }
    try {
      const result = await authModule.isAuthenticationRequired();
      return result === 'required' || result === 'not_required' ? result : 'unknown';
    } catch {
      console.warn('[auth] native isAuthenticationRequired error');
      return 'unknown';
    }
  }

  try {
    const level = await LocalAuthentication.getEnrolledLevelAsync();
    return level !== LocalAuthentication.SecurityLevel.NONE ? 'required' : 'not_required';
  } catch {
    console.warn('[auth] LocalAuthentication getEnrolledLevelAsync error');
    return 'unknown';
  }
}

/**
 * Shared authentication implementation for both normal app launch and widget quick add.
 * Uses Android's native BiometricPrompt with BIOMETRIC_STRONG | DEVICE_CREDENTIAL
 * and fallback to device PIN, pattern, or password.
 *
 * Authorizes both the app unlock and the Android Keystore Vault key in a single user event.
 */
export async function authenticateUnlock(): Promise<boolean> {
  const requirement = await isDeviceAuthenticationRequired();
  const authModule = NativeModules?.KhisafeAuthModule;

  if (requirement === 'unknown') throw new AuthenticationStatusUnavailableError();
  if (requirement === 'not_required') return true;

  // Use native KhisafeAuthModule on Android to ensure the same biometric/credential
  // authentication authorizes both app unlock and the Android Keystore Vault key without
  // introducing a second authentication prompt.
  if (Platform.OS === 'android' && typeof authModule?.authenticate === 'function') {
    try {
      const nativeResult = await authModule.authenticate({
        promptMessage: 'Unlock Khisafe',
        subtitle: 'Authenticate to access your ledger and secure vault',
      });
      return Boolean(nativeResult);
    } catch {
      console.warn('[auth] native authenticate error');
      return false;
    }
  }

  const result = await LocalAuthentication.authenticateAsync({
    promptMessage: 'Unlock Khisafe',
    cancelLabel: 'Cancel',
    disableDeviceFallback: false,
  });

  return result?.success === true;
}
