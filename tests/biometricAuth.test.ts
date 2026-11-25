import { describe, expect, it, jest, beforeEach, afterAll } from '@jest/globals';
import {
  authenticateUnlock,
  isDeviceAuthenticationRequired,
  isDevelopmentEnv,
} from '../src/core/security/biometric';
import { NativeModules, Platform } from 'react-native';
import Constants from 'expo-constants';
import * as LocalAuthentication from 'expo-local-authentication';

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
      expect(required).toBe(false);
    });

    it('successfully unlocks without requiring biometric prompt in dev mode', async () => {
      const authMock = jest.fn<() => Promise<boolean>>().mockResolvedValue(true);
      (NativeModules as any).KhisafeAuthModule = {
        isAuthenticationRequired: jest.fn<() => Promise<boolean>>().mockResolvedValue(false),
        authenticate: authMock,
      };

      const result = await authenticateUnlock();
      expect(result).toBe(true);
      expect(authMock).toHaveBeenCalled();
    });

    it('still succeeds if native module is absent in dev mode', async () => {
      (NativeModules as any).KhisafeAuthModule = undefined;
      const result = await authenticateUnlock();
      expect(result).toBe(true);
    });

    it('tolerates native authenticate error in dev mode without crashing', async () => {
      (NativeModules as any).KhisafeAuthModule = {
        isAuthenticationRequired: jest.fn<() => Promise<boolean>>().mockResolvedValue(false),
        authenticate: jest
          .fn<() => Promise<boolean>>()
          .mockRejectedValue(new Error('Dev simulated error')),
      };

      const result = await authenticateUnlock();
      expect(result).toBe(true);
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
        isAuthenticationRequired: jest.fn<() => Promise<boolean>>().mockResolvedValue(true),
      };

      const required = await isDeviceAuthenticationRequired();
      expect(required).toBe(true);
    });

    it('returns true when native authentication succeeds in production', async () => {
      (NativeModules as any).KhisafeAuthModule = {
        isAuthenticationRequired: jest.fn<() => Promise<boolean>>().mockResolvedValue(true),
        authenticate: jest.fn<() => Promise<boolean>>().mockResolvedValue(true),
      };

      const result = await authenticateUnlock();
      expect(result).toBe(true);
    });

    it('never converts native authentication cancellation into success', async () => {
      (NativeModules as any).KhisafeAuthModule = {
        isAuthenticationRequired: jest.fn<() => Promise<boolean>>().mockResolvedValue(true),
        authenticate: jest.fn<() => Promise<boolean>>().mockResolvedValue(false),
      };

      const result = await authenticateUnlock();
      expect(result).toBe(false);
    });

    it('never converts native authentication error into success', async () => {
      (NativeModules as any).KhisafeAuthModule = {
        isAuthenticationRequired: jest.fn<() => Promise<boolean>>().mockResolvedValue(true),
        authenticate: jest
          .fn<() => Promise<boolean>>()
          .mockRejectedValue(new Error('AUTH_FAILED_LOCKOUT')),
      };

      const result = await authenticateUnlock();
      expect(result).toBe(false);
    });
  });

  describe('Production Mode - Device Auth Not Required (Unsecure Device)', () => {
    beforeEach(() => {
      (Constants.expoConfig!.extra as any).appEnv = 'production';
    });

    it('succeeds when native module confirms unsecure device unlock', async () => {
      (NativeModules as any).KhisafeAuthModule = {
        isAuthenticationRequired: jest.fn<() => Promise<boolean>>().mockResolvedValue(false),
        authenticate: jest.fn<() => Promise<boolean>>().mockResolvedValue(true),
      };

      const result = await authenticateUnlock();
      expect(result).toBe(true);
    });

    it('never converts user cancellation into success even when not required', async () => {
      (NativeModules as any).KhisafeAuthModule = {
        isAuthenticationRequired: jest.fn<() => Promise<boolean>>().mockResolvedValue(false),
        authenticate: jest.fn<() => Promise<boolean>>().mockResolvedValue(false),
      };

      const result = await authenticateUnlock();
      expect(result).toBe(false);
    });

    it('never swallows unexpected native error into success in production', async () => {
      (NativeModules as any).KhisafeAuthModule = {
        isAuthenticationRequired: jest.fn<() => Promise<boolean>>().mockResolvedValue(false),
        authenticate: jest
          .fn<() => Promise<boolean>>()
          .mockRejectedValue(new Error('AUTH_ACTIVITY_UNAVAILABLE')),
      };

      const result = await authenticateUnlock();
      expect(result).toBe(false);
    });
  });
});
