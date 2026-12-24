import { describe, expect, it, jest, beforeEach, afterAll } from '@jest/globals';
import {
  AuthenticationStatusUnavailableError,
  authenticateUnlock,
  isDeviceAuthenticationRequired,
  isDevelopmentEnv,
} from '../src/core/security/biometric';
import { NativeModules, Platform } from 'react-native';
import Constants from 'expo-constants';

jest.mock('expo-constants', () => ({
  expoConfig: {
    extra: {
      appEnv: 'production',
    },
  },
}));

jest.mock('expo-local-authentication', () => ({
  SecurityLevel: {
    NONE: 0,
    SECRET: 1,
    BIOMETRIC: 2,
  },
  getEnrolledLevelAsync: jest.fn(),
  authenticateAsync: jest.fn(),
}));

describe('Biometric Authentication and Error Handling', () => {
  const originalPlatformOs = Platform.OS;

  beforeEach(() => {
    Platform.OS = 'android';
    (Constants.expoConfig!.extra as any).appEnv = 'production';
    (NativeModules as any).KhisafeAuthModule = undefined;
    jest.clearAllMocks();
  });

  afterAll(() => {
    Platform.OS = originalPlatformOs;
  });

  describe('Development Mode', () => {
    beforeEach(() => {
      (Constants.expoConfig!.extra as any).appEnv = 'development';
    });

    it('identifies development environment correctly', () => {
      expect(isDevelopmentEnv()).toBe(true);
    });

    it('does not require device authentication in dev mode', async () => {
      const required = await isDeviceAuthenticationRequired();
      expect(required).toBe('not_required');
    });

    it('unlocks without requesting authentication in dev mode', async () => {
      const authMock = jest.fn<() => Promise<boolean>>().mockResolvedValue(true);
      (NativeModules as any).KhisafeAuthModule = {
        isAuthenticationRequired: jest
          .fn<() => Promise<string>>()
          .mockResolvedValue('not_required'),
        authenticate: authMock,
      };

      const result = await authenticateUnlock();
      expect(result).toBe(true);
      expect(authMock).not.toHaveBeenCalled();
    });

    it('still succeeds if native module is absent in dev mode', async () => {
      (NativeModules as any).KhisafeAuthModule = undefined;
      const result = await authenticateUnlock();
      expect(result).toBe(true);
    });

    it('does not invoke a failing native authenticator in dev mode', async () => {
      (NativeModules as any).KhisafeAuthModule = {
        isAuthenticationRequired: jest
          .fn<() => Promise<string>>()
          .mockResolvedValue('not_required'),
        authenticate: jest
          .fn<() => Promise<boolean>>()
          .mockRejectedValue(new Error('Dev simulated error')),
      };

      const result = await authenticateUnlock();
      expect(result).toBe(true);
      expect(NativeModules.KhisafeAuthModule.authenticate).not.toHaveBeenCalled();
    });
  });

  describe('Production Mode - Device Auth Required', () => {
    beforeEach(() => {
      (Constants.expoConfig!.extra as any).appEnv = 'production';
    });

    it('identifies production environment correctly', () => {
      expect(isDevelopmentEnv()).toBe(false);
    });

    it('reports auth required when native module indicates secure device', async () => {
      (NativeModules as any).KhisafeAuthModule = {
        isAuthenticationRequired: jest.fn<() => Promise<string>>().mockResolvedValue('required'),
      };

      const required = await isDeviceAuthenticationRequired();
      expect(required).toBe('required');
    });

    it('returns true when native authentication succeeds in production', async () => {
      (NativeModules as any).KhisafeAuthModule = {
        isAuthenticationRequired: jest.fn<() => Promise<string>>().mockResolvedValue('required'),
        authenticate: jest.fn<() => Promise<boolean>>().mockResolvedValue(true),
      };

      const result = await authenticateUnlock();
      expect(result).toBe(true);
    });

    it('never converts native authentication cancellation into success', async () => {
      (NativeModules as any).KhisafeAuthModule = {
        isAuthenticationRequired: jest.fn<() => Promise<string>>().mockResolvedValue('required'),
        authenticate: jest.fn<() => Promise<boolean>>().mockResolvedValue(false),
      };

      const result = await authenticateUnlock();
      expect(result).toBe(false);
    });

    it('never converts native authentication error into success', async () => {
      (NativeModules as any).KhisafeAuthModule = {
        isAuthenticationRequired: jest.fn<() => Promise<string>>().mockResolvedValue('required'),
        authenticate: jest
          .fn<() => Promise<boolean>>()
          .mockRejectedValue(new Error('AUTH_FAILED_LOCKOUT')),
      };

      const result = await authenticateUnlock();
      expect(result).toBe(false);
    });
  });

  describe('Production Mode - Device Auth Not Required or Unavailable', () => {
    beforeEach(() => {
      (Constants.expoConfig!.extra as any).appEnv = 'production';
    });

    it('unlocks without prompting when native confirms authentication is not required', async () => {
      const authenticate = jest.fn<() => Promise<boolean>>().mockResolvedValue(false);
      (NativeModules as any).KhisafeAuthModule = {
        isAuthenticationRequired: jest
          .fn<() => Promise<string>>()
          .mockResolvedValue('not_required'),
        authenticate,
      };

      const result = await authenticateUnlock();
      expect(result).toBe(true);
      expect(authenticate).not.toHaveBeenCalled();
    });

    it('fails closed without prompting when authentication status is unknown', async () => {
      const authenticate = jest.fn<() => Promise<boolean>>().mockResolvedValue(true);
      (NativeModules as any).KhisafeAuthModule = {
        isAuthenticationRequired: jest
          .fn<() => Promise<string>>()
          .mockResolvedValue('unknown'),
        authenticate,
      };

      await expect(authenticateUnlock()).rejects.toBeInstanceOf(
        AuthenticationStatusUnavailableError,
      );
      expect(authenticate).not.toHaveBeenCalled();
    });

    it('fails closed when the native authentication status method is unavailable', async () => {
      expect(await isDeviceAuthenticationRequired()).toBe('unknown');
      await expect(authenticateUnlock()).rejects.toBeInstanceOf(
        AuthenticationStatusUnavailableError,
      );
    });
  });
});
