import { afterEach, describe, expect, jest, mock, test } from 'bun:test';
import {
  API_WAKE_RETRY_DELAY_MS,
  RequestTimeoutError,
  apiErrorMessage,
  fetchWithApiWake,
  isApiWakeNetworkError,
  isApiWakeStatus,
} from './api-fetch';

describe('isApiWakeStatus', () => {
  test('treats gateway / timeout statuses as wake failures', () => {
    expect(isApiWakeStatus(502)).toBe(true);
    expect(isApiWakeStatus(503)).toBe(true);
    expect(isApiWakeStatus(504)).toBe(true);
    expect(isApiWakeStatus(401)).toBe(false);
    expect(isApiWakeStatus(404)).toBe(false);
  });
});

describe('apiErrorMessage', () => {
  test('reads message from API and auth error bodies', () => {
    expect(apiErrorMessage(400, '{"error":"BAD","message":"Bad input"}')).toBe(
      'Bad input'
    );
    expect(apiErrorMessage(400, '{"error":"BAD"}')).toBe('BAD');
    expect(apiErrorMessage(429, '{"message":"Slow down"}')).toBe('Slow down');
    expect(apiErrorMessage(400, '{"code":"X","message":"Nope"}')).toBe('Nope');
    expect(apiErrorMessage(500, 'plain')).toBe('plain');
    expect(apiErrorMessage(500, '')).toBe('Request failed (500)');
  });
});

describe('isApiWakeNetworkError', () => {
  test('detects common RN / browser network failures', () => {
    expect(isApiWakeNetworkError(new TypeError('Network request failed'))).toBe(true);
    expect(isApiWakeNetworkError(new Error('Failed to fetch'))).toBe(true);
    expect(isApiWakeNetworkError(new Error('validation failed'))).toBe(false);
  });

  // expo/fetch wraps the platform's text, which seldom says "network".
  test.each([
    'fetch failed: Could not connect to the server.',
    'fetch failed: The Internet connection appears to be offline.',
    'fetch failed: Unable to resolve host "api.test": No address associated with hostname',
    'fetch failed: Failed to connect to api.test/10.0.0.1:443',
  ])('detects the native failure %s', (message) => {
    expect(isApiWakeNetworkError(new Error(message))).toBe(true);
  });
});

describe('fetchWithApiWake', () => {
  test('returns the first successful response', async () => {
    const fetchMock = mock(async () => new Response('ok', { status: 200 }));
    globalThis.fetch = fetchMock as typeof fetch;

    const res = await fetchWithApiWake('https://riftapi.solace.onl/api/v1/health');
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('retries once after a gateway wake status', async () => {
    const fetchMock = mock(async () => {
      if (fetchMock.mock.calls.length === 1) {
        return new Response('starting', { status: 503 });
      }
      return new Response('{"ok":true}', { status: 200 });
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const started = Date.now();
    const res = await fetchWithApiWake('https://riftapi.solace.onl/api/v1/health');
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(Date.now() - started).toBeGreaterThanOrEqual(API_WAKE_RETRY_DELAY_MS - 50);
  });

  test('retries once after a network error then succeeds', async () => {
    const fetchMock = mock(async () => {
      if (fetchMock.mock.calls.length === 1) {
        throw new TypeError('Network request failed');
      }
      return new Response('ok', { status: 200 });
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const res = await fetchWithApiWake('https://riftapi.solace.onl/api/v1/health');
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('never retries writes the API may already have committed', async () => {
    for (const failure of [
      () => new Response('timeout', { status: 504 }),
      () => {
        throw new TypeError('Network request failed');
      },
    ]) {
      const fetchMock = mock(async () => failure());
      globalThis.fetch = fetchMock as typeof fetch;
      await fetchWithApiWake('https://riftapi.solace.onl/api/v1/collection/import', {
        method: 'POST',
      }).catch(() => undefined);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  });

  test('retries read-only POSTs like GETs', async () => {
    const fetchMock = mock(async () => {
      if (fetchMock.mock.calls.length === 1) {
        return new Response('starting', { status: 502 });
      }
      return new Response('{"ok":true}', { status: 200 });
    });
    globalThis.fetch = fetchMock as typeof fetch;

    const res = await fetchWithApiWake(
      'https://riftapi.solace.onl/api/v1/cards/batch',
      { method: 'POST' },
      { readOnly: true }
    );
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('does not retry a 429 whose retry-after outlasts the wake delay', async () => {
    const fetchMock = mock(
      async () =>
        new Response('{"message":"Too many requests."}', {
          status: 429,
          headers: { 'x-retry-after': '30' },
        })
    );
    globalThis.fetch = fetchMock as typeof fetch;

    const res = await fetchWithApiWake(
      'https://riftapi.solace.onl/api/auth/sign-in/email',
      {
        method: 'POST',
      }
    );
    expect(res.status).toBe(429);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('does not retry client errors like 401', async () => {
    const fetchMock = mock(async () => new Response('nope', { status: 401 }));
    globalThis.fetch = fetchMock as typeof fetch;

    const res = await fetchWithApiWake('https://riftapi.solace.onl/api/v1/collection');
    expect(res.status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('request timeout', () => {
  const API = 'https://api.test/api/v1';
  /** Like a real fetch on a dead connection: nothing happens until the signal aborts. */
  const silentServer = () =>
    mock(
      (_input: unknown, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          const fail = () => reject(new Error('fetch failed: request canceled'));
          if (signal?.aborted) fail();
          signal?.addEventListener('abort', fail);
        })
    );
  const outcome = (request: Promise<Response>) => {
    const state: { value: unknown } = { value: 'waiting' };
    request.then(
      (res) => (state.value = res.status),
      (error: unknown) => (state.value = error)
    );
    return state;
  };
  const advance = async (ms: number) => {
    jest.advanceTimersByTime(ms);
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };
  afterEach(() => {
    jest.useRealTimers();
  });

  test('gives up on a silent server after 30 seconds without a second attempt', async () => {
    jest.useFakeTimers();
    const fetchMock = silentServer();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const request = outcome(fetchWithApiWake(`${API}/health`));
    await advance(29_000);
    expect(request.value).toBe('waiting');
    await advance(1_000);
    expect(request.value).toBeInstanceOf(RequestTimeoutError);
    await advance(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('the retry after a wake failure shares the same 30 seconds', async () => {
    jest.useFakeTimers();
    const signals: (AbortSignal | null | undefined)[] = [];
    const silent = silentServer();
    globalThis.fetch = mock(async (input: unknown, init?: RequestInit) => {
      signals.push(init?.signal);
      if (signals.length === 1) throw new TypeError('Failed to fetch');
      return silent(input, init);
    }) as unknown as typeof fetch;
    const request = outcome(fetchWithApiWake(`${API}/health`));
    await advance(0);
    await advance(API_WAKE_RETRY_DELAY_MS);
    expect(signals).toHaveLength(2);
    expect(signals[1]).not.toBe(signals[0]);
    expect(signals[1]?.aborted).toBe(false);
    await advance(30_000 - API_WAKE_RETRY_DELAY_MS);
    expect(request.value).toBeInstanceOf(RequestTimeoutError);
  });

  test('a reply that stalls halfway is aborted too', async () => {
    jest.useFakeTimers();
    let signal: AbortSignal | null | undefined;
    globalThis.fetch = mock(async (_input: unknown, init?: RequestInit) => {
      signal = init?.signal;
      return new Response('{', { status: 200 });
    }) as unknown as typeof fetch;
    await fetchWithApiWake(`${API}/collection`);
    expect(signal?.aborted).toBe(false);
    await advance(30_000);
    expect(signal?.aborted).toBe(true);
  });

  test('a collection import may take minutes', async () => {
    jest.useFakeTimers();
    globalThis.fetch = silentServer() as unknown as typeof fetch;
    const request = outcome(
      fetchWithApiWake(`${API}/collection/import`, { method: 'POST' })
    );
    await advance(240_000);
    expect(request.value).toBe('waiting');
    await advance(60_000);
    expect(request.value).toBeInstanceOf(RequestTimeoutError);
  });

  test("the caller's own signal still cancels, without a retry", async () => {
    jest.useFakeTimers();
    const fetchMock = silentServer();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const caller = new AbortController();
    const request = outcome(
      fetchWithApiWake(`${API}/health`, { signal: caller.signal })
    );
    caller.abort();
    await advance(API_WAKE_RETRY_DELAY_MS);
    expect(request.value).toBeInstanceOf(Error);
    expect(request.value).not.toBeInstanceOf(RequestTimeoutError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
