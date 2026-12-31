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

describe('Unified Google token management', () => {
  beforeEach(() => {
    clearMockSecureStore();
    refreshAsync.mockReset();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('refreshes unified tokens covering both Drive and Gmail scopes', async () => {
    refreshAsync.mockResolvedValue({
      accessToken: 'refreshed-access-token',
      issuedAt: Date.now(),
      expiresIn: 3600,
      tokenType: 'bearer',
      scope: `${GOOGLE_DRIVE_SCOPE} ${GOOGLE_GMAIL_READONLY_SCOPE}`,
    } as unknown as Awaited<ReturnType<typeof AuthSession.refreshAsync>>);

    const driveManager = new GoogleTokenManager(config, 'drive');
    await driveManager.saveUnifiedSignInTokens(
      {
        accessToken: 'expired-access-token',
        refreshToken: 'refresh-token',
        scope: `${GOOGLE_DRIVE_SCOPE} ${GOOGLE_GMAIL_READONLY_SCOPE}`,
      },
      false,
    );

    await expect(driveManager.getAccessToken()).resolves.toBe('refreshed-access-token');
    expect(refreshAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        scopes: expect.arrayContaining([GOOGLE_DRIVE_SCOPE, GOOGLE_GMAIL_READONLY_SCOPE]),
      }),
      expect.anything(),
    );
  });

  it('requires reauthorization when no unified token is committed', async () => {
    const tokenManager = new GoogleTokenManager(config, 'drive');

    await expect(tokenManager.getAccessToken()).rejects.toBeInstanceOf(
      GoogleReauthorizationRequiredError,
    );
    expect(refreshAsync).not.toHaveBeenCalled();
  });

  it('returns Gmail access token from the committed unified token', async () => {
    const tokenManager = new GoogleTokenManager(config, 'gmail');
    await tokenManager.saveUnifiedSignInTokens(
      {
        accessToken: 'fresh-unified-token',
        refreshToken: 'unified-refresh-token',
        expiresIn: 3600,
        scope: `${GOOGLE_DRIVE_SCOPE} ${GOOGLE_GMAIL_READONLY_SCOPE}`,
      },
      false,
    );

    await expect(tokenManager.getAccessToken()).resolves.toBe('fresh-unified-token');
    expect(refreshAsync).not.toHaveBeenCalled();
  });

  it('revokes and clears unified Google credentials on disconnect', async () => {
    const tokenManager = new GoogleTokenManager(config, 'gmail');
    await tokenManager.saveUnifiedSignInTokens(
      {
        accessToken: 'unified-access-token',
        refreshToken: 'unified-refresh-token',
        expiresIn: 3600,
        scope: `${GOOGLE_DRIVE_SCOPE} ${GOOGLE_GMAIL_READONLY_SCOPE}`,
      },
      false,
    );
    const revokeFetch = jest.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit): Promise<Response> =>
        ({ ok: true }) as Response,
    );
    globalThis.fetch = revokeFetch as typeof fetch;

    await tokenManager.revokeAndClear();

    expect(revokeFetch).toHaveBeenCalledWith(
      'https://oauth2.googleapis.com/revoke',
      expect.objectContaining({ body: 'token=unified-refresh-token' }),
    );
    expect(await SecureStore.getItemAsync('google_account_access_token')).toBeNull();
    expect(await SecureStore.getItemAsync('google_account_refresh_token')).toBeNull();
    expect(await SecureStore.getItemAsync('google_account_scope_version')).toBeNull();
  });

  it('preserves the unified refresh token after a temporary refresh error', async () => {
    refreshAsync.mockRejectedValue(new Error('Temporary network error'));
    const tokenManager = new GoogleTokenManager(config, 'gmail');
    await tokenManager.saveUnifiedSignInTokens(
      {
        accessToken: 'expired-token',
        refreshToken: 'unified-refresh-token',
        scope: `${GOOGLE_DRIVE_SCOPE} ${GOOGLE_GMAIL_READONLY_SCOPE}`,
      },
      false,
    );

    await expect(tokenManager.getAccessToken()).rejects.toThrow('Temporary network error');
    expect(await SecureStore.getItemAsync('google_account_refresh_token')).toBe(
      'unified-refresh-token',
    );
  });

  it('clears unified credentials when Google rejects the refresh token with invalid_grant', async () => {
    refreshAsync.mockRejectedValue({
      params: { error: 'invalid_grant' },
    } as unknown as Error);
    const tokenManager = new GoogleTokenManager(config, 'gmail');
    await tokenManager.saveUnifiedSignInTokens(
      {
        accessToken: 'expired-token',
        refreshToken: 'invalid-refresh-token',
        scope: `${GOOGLE_DRIVE_SCOPE} ${GOOGLE_GMAIL_READONLY_SCOPE}`,
      },
      false,
    );

    await expect(tokenManager.getAccessToken()).rejects.toBeInstanceOf(
      GoogleReauthorizationRequiredError,
    );
    expect(await SecureStore.getItemAsync('google_account_refresh_token')).toBeNull();
    expect(await SecureStore.getItemAsync('google_account_access_token')).toBeNull();
  });
});
