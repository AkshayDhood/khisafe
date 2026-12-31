import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { GoogleApiClient, GoogleApiError } from '../src/core/google/googleApiClient';
import {
  GoogleReauthorizationRequiredError,
  type GoogleTokenManager,
} from '../src/core/google/googleTokenManager';

function makeTokenManager(impl?: (force?: boolean) => Promise<string>): GoogleTokenManager {
  return {
    getAccessToken: jest.fn(impl ?? (async () => 'test-access-token')),
  } as unknown as GoogleTokenManager;
}

describe('GoogleApiClient security & error handling', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    jest.useRealTimers();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('rejects invalid URLs, non-HTTPS endpoints, and disallowed Drive/Gmail paths or methods', async () => {
    const driveClient = new GoogleApiClient(makeTokenManager(), 'drive');
    const gmailClient = new GoogleApiClient(makeTokenManager(), 'gmail');

    await expect(driveClient.requestJson('not-a-url')).rejects.toMatchObject({
      category: 'api',
    });
    await expect(
      driveClient.requestJson('http://www.googleapis.com/drive/v3/files'),
    ).rejects.toThrow(/HTTPS/);
    await expect(
      driveClient.requestJson('https://evil.example.com/drive/v3/files'),
    ).rejects.toThrow(/unsupported endpoint/);

    // Gmail must be read-only GET
    await expect(
      gmailClient.requestJson('https://gmail.googleapis.com/gmail/v1/users/me/messages', {
        method: 'POST',
      }),
    ).rejects.toThrow(/read-only/);

    // Gmail message search must be date-bounded and scoped to Inbox & Trash
    await expect(
      gmailClient.requestJson(
        'https://gmail.googleapis.com/gmail/v1/users/me/messages?q=in:anywhere&includeSpamTrash=true&maxResults=10',
      ),
    ).rejects.toThrow(/date-bounded/);

    // Gmail message retrieval must use metadata or full format
    await expect(
      gmailClient.requestJson(
        'https://gmail.googleapis.com/gmail/v1/users/me/messages/msg123?format=raw',
      ),
    ).rejects.toThrow(/metadata or full/);
  });

  it('handles 204, empty bodies, invalid JSON, and valid JSON responses', async () => {
    const client = new GoogleApiClient(makeTokenManager(), 'gmail');
    const url = 'https://gmail.googleapis.com/gmail/v1/users/me/profile';

    globalThis.fetch = jest.fn(async () => new Response(null, { status: 204 })) as typeof fetch;
    expect(await client.requestJson(url)).toEqual({});

    globalThis.fetch = jest.fn(async () => new Response('   ', { status: 200 })) as typeof fetch;
    expect(await client.requestJson(url)).toEqual({});

    globalThis.fetch = jest.fn(
      async () =>
        new Response('<html>oops</html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
    ) as typeof fetch;
    await expect(client.requestJson(url)).rejects.toMatchObject({ category: 'api', status: 200 });

    globalThis.fetch = jest.fn(
      async () => new Response(JSON.stringify({ emailAddress: 'a@b.com' }), { status: 200 }),
    ) as typeof fetch;
    expect(await client.requestJson(url)).toEqual({ emailAddress: 'a@b.com' });
  });

  it('refreshes access token once on 401 and retries authorizedFetch', async () => {
    const tokenManager = makeTokenManager(async (force) => (force ? 'fresh-token' : 'stale-token'));
    const client = new GoogleApiClient(tokenManager, 'drive');
    const fetchMock = jest
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('{}', { status: 401 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await client.requestJson<{ ok: boolean }>(
      'https://www.googleapis.com/drive/v3/files',
    );
    expect(result).toEqual({ ok: true });
    expect(tokenManager.getAccessToken).toHaveBeenCalledWith(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('maps HTTP error statuses to GoogleApiError categories correctly', async () => {
    const client = new GoogleApiClient(makeTokenManager(), 'drive');
    const url = 'https://www.googleapis.com/drive/v3/files';

    const cases: { status: number; body: object; category: string; retryable: boolean }[] = [
      { status: 401, body: {}, category: 'authentication', retryable: false },
      {
        status: 403,
        body: { error: { errors: [{ reason: 'storageQuotaExceeded' }] } },
        category: 'storage',
        retryable: false,
      },
      {
        status: 403,
        body: { error: { errors: [{ reason: 'userRateLimitExceeded' }] } },
        category: 'rate_limit',
        retryable: true,
      },
      { status: 403, body: {}, category: 'permission', retryable: false },
      { status: 404, body: {}, category: 'not_found', retryable: false },
      { status: 429, body: {}, category: 'rate_limit', retryable: true },
      { status: 503, body: {}, category: 'server', retryable: true },
      { status: 400, body: {}, category: 'api', retryable: false },
    ];

    for (const c of cases) {
      globalThis.fetch = jest.fn(
        async () => new Response(JSON.stringify(c.body), { status: c.status }),
      ) as typeof fetch;
      await expect(client.requestJson(url, { method: 'POST' })).rejects.toMatchObject({
        category: c.category,
        status: c.status,
        retryable: c.retryable,
      });
    }
  });

  it('maps token refresh failures accurately', async () => {
    const reauthClient = new GoogleApiClient(
      makeTokenManager(async () => {
        throw new GoogleReauthorizationRequiredError();
      }),
      'gmail',
    );
    await expect(reauthClient.getUploadToken()).rejects.toMatchObject({
      category: 'authentication',
      status: 401,
    });

    const oauthConfigClient = new GoogleApiClient(
      makeTokenManager(async () => {
        throw { params: { error: 'invalid_client' } };
      }),
      'drive',
    );
    await expect(oauthConfigClient.refreshAccessToken()).rejects.toMatchObject({
      category: 'api',
      status: 400,
    });

    const tempUnavailClient = new GoogleApiClient(
      makeTokenManager(async () => {
        throw { params: { error: 'temporarily_unavailable' } };
      }),
      'drive',
    );
    await expect(tempUnavailClient.refreshAccessToken()).rejects.toMatchObject({
      category: 'network',
      retryable: true,
    });

    const networkClient = new GoogleApiClient(
      makeTokenManager(async () => {
        throw new GoogleApiError('network', 'Offline', undefined, true);
      }),
      'drive',
    );
    await expect(networkClient.getUploadToken()).rejects.toMatchObject({
      category: 'network',
      retryable: true,
    });
  });
});
