import * as AuthSession from 'expo-auth-session';
import * as SecureStore from 'expo-secure-store';
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { GoogleOAuthConfig } from '../src/core/google/googleOAuthConfig';
import { GOOGLE_DRIVE_SCOPE } from '../src/core/google/googlePermissions';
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

describe('Google Drive token scope', () => {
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

  it('revokes legacy broad-scope tokens and requires a fresh sign-in', async () => {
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
    expect(revokeFetch).toHaveBeenCalledWith(
      'https://oauth2.googleapis.com/revoke',
      expect.objectContaining({ body: 'token=legacy-refresh-token' }),
    );
    expect(await SecureStore.getItemAsync('google_drive_access_token')).toBeNull();
    expect(await SecureStore.getItemAsync('google_drive_refresh_token')).toBeNull();
    expect(refreshAsync).not.toHaveBeenCalled();
  });
});
