import { apiErrorMessage, fetchWithApiWake } from '@/lib/api-fetch';
import { getApiUrl } from '@/lib/api-url';
import { getAuthCookieHeader } from '@/lib/auth-cookie';
import { logActionFailure } from '@/lib/logger';

// Authed routes: attach Better Auth cookies manually (public catalog uses client.ts).

export const API_URL = getApiUrl();

export class RemoteApiError extends Error {
  constructor(
    readonly status: number,
    readonly path: string,
    readonly body: string
  ) {
    super(apiErrorMessage(status, body));
    this.name = 'RemoteApiError';
  }
}

let onUnauthorized: () => void = () => undefined;

/** Called when the server no longer accepts this session; see `services/accountSession.ts`. */
export function setUnauthorizedHandler(handler: () => void): void {
  onUnauthorized = handler;
}

async function authHeaders(
  extra?: Record<string, string>
): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...extra,
  };

  if (typeof document === 'undefined') {
    headers['X-Astral-Request'] = '1';
    const cookie = await getAuthCookieHeader();
    if (cookie) headers.cookie = cookie;
  }

  return headers;
}

export async function authedFetch<T>(
  path: string,
  init?: {
    method?: string;
    body?: unknown;
    headers?: Record<string, string>;
  }
): Promise<T> {
  const method = init?.method ?? 'GET';
  const headers = await authHeaders({
    ...(init?.body == null ? {} : { 'Content-Type': 'application/json' }),
    ...init?.headers,
  });

  let res: Response;
  try {
    res = await fetchWithApiWake(`${API_URL}${path}`, {
      method,
      credentials: 'include',
      cache: 'no-store',
      headers,
      body: init?.body == null ? undefined : JSON.stringify(init.body),
    });
  } catch (error) {
    logActionFailure('api.fetch', error, { path, method });
    throw error;
  }

  const text = await res.text();
  if (!res.ok) {
    if (res.status === 401) onUnauthorized();
    const apiError = new RemoteApiError(res.status, path, text);
    logActionFailure('api.request', apiError, {
      path,
      method,
      status: res.status,
      hasAuthCookie: Boolean(headers.cookie),
    });
    throw apiError;
  }

  try {
    return (text ? JSON.parse(text) : undefined) as T;
  } catch (error) {
    logActionFailure('api.parse', error, { path, method });
    throw error;
  }
}

export async function authedFetchText(
  path: string,
  init?: { method?: string; accept?: string }
): Promise<string> {
  const method = init?.method ?? 'GET';
  const headers = await authHeaders({
    Accept: init?.accept ?? 'text/plain',
  });

  let res: Response;
  try {
    res = await fetchWithApiWake(`${API_URL}${path}`, {
      method,
      credentials: 'include',
      cache: 'no-store',
      headers,
    });
  } catch (error) {
    logActionFailure('api.fetch', error, { path, method });
    throw error;
  }

  const text = await res.text();
  if (!res.ok) {
    if (res.status === 401) onUnauthorized();
    const apiError = new RemoteApiError(res.status, path, text);
    logActionFailure('api.request', apiError, { path, method, status: res.status });
    throw apiError;
  }

  return text;
}

export function parseOrThrow<T>(
  action: string,
  schema: { parse: (input: unknown) => T },
  input: unknown,
  context?: Record<string, unknown>
): T {
  try {
    return schema.parse(input);
  } catch (error) {
    logActionFailure(action, error, context);
    throw error;
  }
}
