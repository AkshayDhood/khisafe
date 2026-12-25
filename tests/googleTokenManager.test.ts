import * as AuthSession from 'expo-auth-session';
import * as SecureStore from 'expo-secure-store';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { GoogleOAuthConfig } from '../src/core/google/googleOAuthConfig';
import {
  GOOGLE_DRIVE_SCOPE,
  GOOGLE_GMAIL_READONLY_SCOPE,
} from '../src/core/google/googlePermissions';
import {
  GoogleReauthorizationRequiredError,
  GoogleTokenManager,
} from '../src/core/google/googleTokenManager';
import { clearMockSecureStore } from './mocks/expoSecureStore';

const config: GoogleOAuthConfig = {
  appEnv: 'development',
  androidClientId: '123456789-dev.apps.googleusercontent.com',
  webClientId: null,
};

const refreshAsync = jest.mocked(AuthSession.refreshAsync);
const originalFetch = globalThis.fetch;

describe('Google token scope isolation', () => {
  beforeEach(() => {
    clearMockSecureStore();
    refreshAsync.mockReset();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('uses the per-file Drive scope when refreshing tokens', async () => {
    refreshAsync.mockResolvedValue({
      accessToken: 'refreshed-access-token',
      issuedAt: Date.now(),
      expiresIn: 3600,
      tokenType: 'bearer',
    } as unknown as Awaited<ReturnType<typeof AuthSession.refreshAsync>>);

    const tokenManager = new GoogleTokenManager(config);
    await tokenManager.saveSignInTokens(
      { accessToken: 'expired-access-token', refreshToken: 'refresh-token' },
      false,
    );

    await expect(tokenManager.getAccessToken()).resolves.toBe('refreshed-access-token');
    expect(refreshAsync).toHaveBeenCalledWith(
      expect.objectContaining({ scopes: [GOOGLE_DRIVE_SCOPE] }),
      expect.anything(),
    );
  });

  it('preserves legacy broad-scope tokens for migration and requires a fresh sign-in', async () => {
    await SecureStore.setItemAsync('google_drive_access_token', 'legacy-access-token');
    await SecureStore.setItemAsync('google_drive_refresh_token', 'legacy-refresh-token');
    await SecureStore.setItemAsync('google_drive_access_token_expiry', String(Date.now() + 60_000));
    const revokeFetch = jest.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit): Promise<Response> =>
        ({ ok: true }) as Response,
    );
    globalThis.fetch = revokeFetch as typeof fetch;

    const tokenManager = new GoogleTokenManager(config);

    await expect(tokenManager.getAccessToken()).rejects.toBeInstanceOf(
      GoogleReauthorizationRequiredError,
    );
    expect(revokeFetch).not.toHaveBeenCalled();
    expect(await SecureStore.getItemAsync('google_drive_access_token')).toBe('legacy-access-token');
    expect(await SecureStore.getItemAsync('google_drive_refresh_token')).toBe(
      'legacy-refresh-token',
    );
    expect(refreshAsync).not.toHaveBeenCalled();
  });

  it('refreshes Gmail with only its read-only scope', async () => {
    refreshAsync.mockResolvedValue({
      accessToken: 'gmail-access-token',
      issuedAt: Date.now(),
      expiresIn: 3600,
      tokenType: 'bearer',
    } as unknown as Awaited<ReturnType<typeof AuthSession.refreshAsync>>);

    const tokenManager = new GoogleTokenManager(config, 'gmail');
    await tokenManager.saveSignInTokens(
      { accessToken: 'expired-gmail-token', refreshToken: 'gmail-refresh-token' },
      false,
    );

    await expect(tokenManager.getAccessToken()).resolves.toBe('gmail-access-token');
    expect(refreshAsync).toHaveBeenCalledWith(
      expect.objectContaining({ scopes: [GOOGLE_GMAIL_READONLY_SCOPE] }),
      expect.anything(),
    );
  });

  it('revokes and clears both unified/legacy Drive and Gmail credentials on disconnect', async () => {
    await SecureStore.setItemAsync('google_gmail_access_token', 'gmail-access-token');
    await SecureStore.setItemAsync('google_gmail_refresh_token', 'gmail-refresh-token');
    await SecureStore.setItemAsync('google_drive_access_token', 'drive-access-token');
    await SecureStore.setItemAsync('google_drive_refresh_token', 'drive-refresh-token');
    const revokeFetch = jest.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit): Promise<Response> =>
        ({ ok: true }) as Response,
    );
    globalThis.fetch = revokeFetch as typeof fetch;

    await new GoogleTokenManager(config, 'gmail').revokeAndClear();

    expect(revokeFetch).toHaveBeenCalledWith(
      'https://oauth2.googleapis.com/revoke',
      expect.objectContaining({ body: 'token=drive-refresh-token' }),
    );
    expect(revokeFetch).toHaveBeenCalledWith(
      'https://oauth2.googleapis.com/revoke',
      expect.objectContaining({ body: 'token=gmail-refresh-token' }),
    );
    expect(await SecureStore.getItemAsync('google_gmail_access_token')).toBeNull();
    expect(await SecureStore.getItemAsync('google_gmail_refresh_token')).toBeNull();
    expect(await SecureStore.getItemAsync('google_drive_access_token')).toBeNull();
    expect(await SecureStore.getItemAsync('google_drive_refresh_token')).toBeNull();
  });

  it('preserves a Gmail refresh token after a temporary refresh error', async () => {
    refreshAsync.mockRejectedValue(new Error('Temporary network error'));
    const tokenManager = new GoogleTokenManager(config, 'gmail');
    await tokenManager.saveSignInTokens(
      { accessToken: 'expired-gmail-token', refreshToken: 'gmail-refresh-token' },
      false,
    );

    await expect(tokenManager.getAccessToken()).rejects.toThrow('Temporary network error');
    expect(await SecureStore.getItemAsync('google_gmail_refresh_token')).toBe(
      'gmail-refresh-token',
    );
  });

  it('clears only Gmail credentials when Google rejects its refresh token', async () => {
    refreshAsync.mockRejectedValue({
      params: { error: 'invalid_grant' },
    } as unknown as Error);
    await SecureStore.setItemAsync('google_drive_access_token', 'drive-access-token');
    await SecureStore.setItemAsync('google_drive_refresh_token', 'drive-refresh-token');
    const tokenManager = new GoogleTokenManager(config, 'gmail');
    await tokenManager.saveSignInTokens(
      { accessToken: 'expired-gmail-token', refreshToken: 'invalid-gmail-refresh-token' },
      false,
    );

    await expect(tokenManager.getAccessToken()).rejects.toBeInstanceOf(
      GoogleReauthorizationRequiredError,
    );
    expect(await SecureStore.getItemAsync('google_gmail_refresh_token')).toBeNull();
    expect(await SecureStore.getItemAsync('google_drive_access_token')).toBe('drive-access-token');
    expect(await SecureStore.getItemAsync('google_drive_refresh_token')).toBe(
      'drive-refresh-token',
    );
  });
});
