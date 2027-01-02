import {
  GoogleReauthorizationRequiredError,
  GoogleTokenManager,
  type GoogleService,
} from './googleTokenManager';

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
  constructor(
    private readonly tokenManager: GoogleTokenManager,
    private readonly service: GoogleService = 'drive',
  ) {}

  async getUploadToken(forceRefresh = false): Promise<string> {
    try {
      return await this.tokenManager.getAccessToken(forceRefresh);
    } catch (cause) {
      throw tokenRefreshError(cause, this.service);
    }
  }

  async refreshAccessToken(): Promise<string> {
    try {
      return await this.tokenManager.getAccessToken(true);
    } catch (cause) {
      throw tokenRefreshError(cause, this.service);
    }
  }

  async requestJson<T>(url: string, init: RequestInit = {}): Promise<T> {
    const method = (init.method ?? 'GET').toUpperCase();
    assertAllowedEndpoint(url, method, this.service);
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
        if (response.status === 204) return {} as T;
        let rawBody = '';
        try {
          rawBody = await response.text();
        } catch {
          throw new GoogleApiError(
            'api',
            `${this.service === 'drive' ? 'Google Drive' : 'Gmail'} response could not be read (HTTP ${response.status}).`,
            response.status,
          );
        }
        if (!rawBody.trim()) return {} as T;
        try {
          return JSON.parse(rawBody) as T;
        } catch {
          const contentType = response.headers.get('content-type') ?? 'unknown';
          throw new GoogleApiError(
            'api',
            `${this.service === 'drive' ? 'Google Drive' : 'Gmail'} returned an unreadable response (HTTP ${response.status}, ${contentType}).`,
            response.status,
          );
        }
      }

      const error = await toGoogleApiError(response, this.service);
      if (!retryableMethod || !error.retryable || attempt === attempts - 1) throw error;
      await delay(300 * 2 ** attempt);
    }

    throw new GoogleApiError('api', 'Google Drive request failed.');
  }

  async authorizedFetch(url: string, init: RequestInit = {}): Promise<Response> {
    assertAllowedEndpoint(url, (init.method ?? 'GET').toUpperCase(), this.service);
    const token = await this.getUploadToken();
    const response = await fetchWithAuthorization(url, init, token);
    if (response.status !== 401) return response;

    let refreshedToken: string;
    try {
      refreshedToken = await this.tokenManager.getAccessToken(true);
    } catch (cause) {
      throw tokenRefreshError(cause, this.service);
    }
    return fetchWithAuthorization(url, init, refreshedToken);
  }
}

function tokenRefreshError(cause: unknown, service: GoogleService): GoogleApiError {
  if (cause instanceof GoogleApiError) return cause;
  if (cause instanceof GoogleReauthorizationRequiredError) {
    return new GoogleApiError(
      'authentication',
      `Google ${service === 'drive' ? 'Drive' : 'Gmail'} authorization expired. Reconnect the integration.`,
      401,
    );
  }
  const oauthErrorCode = getOAuthErrorCode(cause);
  if (oauthErrorCode === 'temporarily_unavailable' || oauthErrorCode === 'server_error') {
    return new GoogleApiError(
      'network',
      'Network connection failed while refreshing Google authorization. Try again when online.',
      undefined,
      true,
    );
  }
  if (oauthErrorCode === 'invalid_client' || oauthErrorCode === 'unauthorized_client') {
    return new GoogleApiError(
      'api',
      `Google ${service === 'drive' ? 'Drive' : 'Gmail'} OAuth client configuration is invalid (${oauthErrorCode}). Check the app OAuth configuration.`,
      400,
    );
  }
  if (oauthErrorCode) {
    return new GoogleApiError(
      'api',
      `Google ${service === 'drive' ? 'Drive' : 'Gmail'} could not refresh authorization. Check the OAuth configuration and reconnect.`,
      400,
    );
  }
  return new GoogleApiError(
    'network',
    'Network connection failed while refreshing Google authorization. Try again when online.',
    undefined,
    true,
  );
}

function getOAuthErrorCode(cause: unknown): string | null {
  if (!cause || typeof cause !== 'object' || !('params' in cause)) return null;
  const params = cause.params;
  if (
    typeof params === 'object' &&
    params !== null &&
    'error' in params &&
    typeof params.error === 'string'
  ) {
    return params.error;
  }
  return null;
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

async function toGoogleApiError(
  response: Response,
  service: GoogleService,
): Promise<GoogleApiError> {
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
      `Google ${service === 'drive' ? 'Drive' : 'Gmail'} authorization expired. Reconnect the integration.`,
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
      service === 'drive'
        ? 'Google Drive access was denied. Reconnect and approve Drive access.'
        : 'Gmail read access was denied. Reconnect Gmail and approve read-only access.',
      403,
    );
  }
  if (response.status === 404) {
    return new GoogleApiError(
      'not_found',
      service === 'drive'
        ? 'The Drive folder or backup file was not found.'
        : 'The Gmail message is no longer available.',
      404,
    );
  }
  if (response.status === 429) {
    return new GoogleApiError(
      'rate_limit',
      `${service === 'drive' ? 'Google Drive' : 'Gmail'} is receiving too many requests. Khisafe will retry later.`,
      429,
      true,
    );
  }
  if (response.status >= 500) {
    return new GoogleApiError(
      'server',
      `${service === 'drive' ? 'Google Drive' : 'Gmail'} is temporarily unavailable. Khisafe will retry later.`,
      response.status,
      true,
    );
  }
  return new GoogleApiError(
    'api',
    `${service === 'drive' ? 'Google Drive' : 'Gmail'} could not complete the request.`,
    response.status,
  );
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function assertAllowedEndpoint(urlValue: string, method: string, service: GoogleService): void {
  let url: URL;
  try {
    url = new URL(urlValue);
  } catch {
    throw new GoogleApiError('api', 'Google API endpoint is invalid.');
  }
  if (url.protocol !== 'https:') {
    throw new GoogleApiError('api', 'Google API requests must use HTTPS.');
  }

  if (service === 'drive') {
    const validHost = url.hostname === 'www.googleapis.com';
    const validPath =
      url.pathname.startsWith('/drive/v3/') || url.pathname.startsWith('/upload/drive/v3/');
    if (!validHost || !validPath) {
      throw new GoogleApiError('api', 'Google Drive request targeted an unsupported endpoint.');
    }
    return;
  }

  if (method !== 'GET' || url.hostname !== 'gmail.googleapis.com') {
    throw new GoogleApiError('api', 'Gmail requests are restricted to read-only API calls.');
  }
  if (url.pathname === '/gmail/v1/users/me/profile') return;

  const listPath = url.pathname === '/gmail/v1/users/me/messages';
  const messagePath = /^\/gmail\/v1\/users\/me\/messages\/[A-Za-z0-9_-]+$/.test(url.pathname);
  if (!listPath && !messagePath) {
    throw new GoogleApiError('api', 'Gmail request targeted an unsupported endpoint.');
  }

  if (listPath) {
    const query = url.searchParams.get('q') ?? '';
    const hasRequiredSearchShape = /^after:\d+ -in:spam -in:drafts -in:sent$/i.test(query);
    const includeSpamTrash = url.searchParams.get('includeSpamTrash') === 'true';
    const maxResults = Number(url.searchParams.get('maxResults'));
    if (
      !hasRequiredSearchShape ||
      !includeSpamTrash ||
      !Number.isInteger(maxResults) ||
      maxResults < 1 ||
      maxResults > 500
    ) {
      throw new GoogleApiError(
        'api',
        'Gmail message searches must be date-bounded and exclude Spam, Drafts, and Sent mail.',
      );
    }
    return;
  }

  const format = url.searchParams.get('format');
  if (format !== 'metadata' && format !== 'full') {
    throw new GoogleApiError('api', 'Gmail message retrieval must use metadata or full format.');
  }
}
