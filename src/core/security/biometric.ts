import * as LocalAuthentication from 'expo-local-authentication';
import Constants from 'expo-constants';
import { NativeModules, Platform } from 'react-native';

const { KhisafeAuthModule } = NativeModules;

export function getAppEnv(): string {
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
 * - In staging / production: enabled if device has a secure screen lock.
 * - If device has no secure lock: disabled in every environment.
 */
export async function isDeviceAuthenticationRequired(): Promise<boolean> {
  if (Platform.OS === 'android' && KhisafeAuthModule?.isAuthenticationRequired) {
    try {
      const required = await KhisafeAuthModule.isAuthenticationRequired();
      return Boolean(required);
    } catch {
      // Fallback below
    }
  }

  if (isDevelopmentEnv()) {
    return false;
  }

  try {
    const level = await LocalAuthentication.getEnrolledLevelAsync();
    return level !== LocalAuthentication.SecurityLevel.NONE;
  } catch {
    return false;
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
  const required = await isDeviceAuthenticationRequired();
  if (!required) {
    return true;
  }

  // Use native KhisafeAuthModule on Android to ensure the same biometric/credential
  // authentication authorizes both app unlock and the Android Keystore Vault key without
  // introducing a second authentication prompt.
  if (Platform.OS === 'android' && typeof KhisafeAuthModule?.authenticate === 'function') {
    try {
      const nativeResult = await KhisafeAuthModule.authenticate({
        promptMessage: 'Unlock Khisafe',
        subtitle: 'Authenticate to access your ledger and secure vault',
      });
      return Boolean(nativeResult);
    } catch (nativeError) {
      console.warn('[auth] native authenticate error', nativeError);
      return false;
    }
  }

  const result = await LocalAuthentication.authenticateAsync({
    promptMessage: 'Unlock Khisafe',
    cancelLabel: 'Cancel',
    disableDeviceFallback: false,
  });

  return result.success === true;
}
