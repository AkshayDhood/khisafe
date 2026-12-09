import { GoogleReauthorizationRequiredError, GoogleTokenManager } from './googleTokenManager';

export type GoogleApiErrorCategory =
  | 'authentication'
  | 'permission'
  | 'quota'
  | 'storage'
  | 'not_found'
  | 'rate_limit'
  | 'network'
  | 'server'
  | 'api';

export class GoogleApiError extends Error {
  constructor(
    readonly category: GoogleApiErrorCategory,
    message: string,
    readonly status?: number,
    readonly retryable = false,
  ) {
    super(message);
    this.name = 'GoogleApiError';
  }
}

export class GoogleApiClient {
  constructor(private readonly tokenManager: GoogleTokenManager) {}

  getUploadToken(forceRefresh = false): Promise<string> {
    return this.tokenManager.getAccessToken(forceRefresh);
  }

  refreshAccessToken(): Promise<string> {
    return this.tokenManager.getAccessToken(true);
  }

  async requestJson<T>(url: string, init: RequestInit = {}): Promise<T> {
    const method = (init.method ?? 'GET').toUpperCase();
    const retryableMethod = method === 'GET';
    const attempts = retryableMethod ? 3 : 1;

    for (let attempt = 0; attempt < attempts; attempt += 1) {
      let response: Response;
      try {
        response = await this.authorizedFetch(url, init);
      } catch (cause) {
        if (cause instanceof GoogleReauthorizationRequiredError) {
          throw new GoogleApiError('authentication', cause.message, 401);
        }
        if (cause instanceof GoogleApiError && cause.category !== 'network') throw cause;
        if (!retryableMethod || attempt === attempts - 1) {
          throw cause instanceof GoogleApiError
            ? cause
            : new GoogleApiError(
                'network',
                'Network connection failed. Try again when online.',
                undefined,
                true,
              );
        }
        await delay(300 * 2 ** attempt);
        continue;
      }

      if (response.ok) {
        try {
          return (await response.json()) as T;
        } catch {
          throw new GoogleApiError('api', 'Google Drive returned an unreadable response.');
        }
      }

      const error = await toGoogleApiError(response);
      if (!retryableMethod || !error.retryable || attempt === attempts - 1) throw error;
      await delay(300 * 2 ** attempt);
    }

    throw new GoogleApiError('api', 'Google Drive request failed.');
  }

  async authorizedFetch(url: string, init: RequestInit = {}): Promise<Response> {
    const token = await this.getUploadToken();
    const response = await fetchWithAuthorization(url, init, token);
    if (response.status !== 401) return response;

    let refreshedToken: string;
    try {
      refreshedToken = await this.tokenManager.getAccessToken(true);
    } catch {
      throw new GoogleApiError(
        'authentication',
        'Google authorization expired. Reconnect your Google account.',
        401,
      );
    }
    return fetchWithAuthorization(url, init, refreshedToken);
  }
}

async function fetchWithAuthorization(
  url: string,
  init: RequestInit,
  token: string,
): Promise<Response> {
  try {
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${token}`);
    return await fetch(url, { ...init, headers });
  } catch {
    throw new GoogleApiError(
      'network',
      'Network connection failed. Try again when online.',
      undefined,
      true,
    );
  }
}

async function toGoogleApiError(response: Response): Promise<GoogleApiError> {
  let reason = '';
  try {
    const payload = (await response.json()) as {
      error?: { message?: string; errors?: { reason?: string }[] };
    };
    reason = payload.error?.errors?.[0]?.reason ?? payload.error?.message ?? '';
  } catch {
    reason = '';
  }

  if (response.status === 401) {
    return new GoogleApiError(
      'authentication',
      'Google authorization expired. Reconnect your Google account.',
      401,
    );
  }
  if (response.status === 403 && /storageQuotaExceeded/i.test(reason)) {
    return new GoogleApiError(
      'storage',
      'Google Drive storage is full. Free up Drive space and retry.',
      403,
    );
  }
  if (response.status === 403 && /rateLimit|userRateLimit/i.test(reason)) {
    return new GoogleApiError(
      'rate_limit',
      'Google Drive is receiving too many requests. Khisafe will retry later.',
      403,
      true,
    );
  }
  if (response.status === 403) {
    return new GoogleApiError(
      'permission',
      'Google Drive access was denied. Reconnect and approve Drive access.',
      403,
    );
  }
  if (response.status === 404) {
    return new GoogleApiError('not_found', 'The Drive folder or backup file was not found.', 404);
  }
  if (response.status === 429) {
    return new GoogleApiError(
      'rate_limit',
      'Google Drive is receiving too many requests. Khisafe will retry later.',
      429,
      true,
    );
  }
  if (response.status >= 500) {
    return new GoogleApiError(
      'server',
      'Google Drive is temporarily unavailable. Khisafe will retry later.',
      response.status,
      true,
    );
  }
  return new GoogleApiError('api', 'Google Drive could not complete the request.', response.status);
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
