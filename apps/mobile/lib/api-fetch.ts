import { ApiErrorResponse } from '@riftbound/contracts';

export const API_WAKE_RETRY_DELAY_MS = 4_000;
/** Covers the whole request: a retry after a wake failure and reading the reply included. */
const REQUEST_TIMEOUT_MS = 30_000;
/** The API allows an import two minutes to upload and 30 s to queue before it starts working. */
const IMPORT_TIMEOUT_MS = 5 * 60_000;

const WAKE_STATUS_CODES = new Set([408, 425, 429, 502, 503, 504]);
// The API rejects these before doing any work, so retrying cannot duplicate a write.
const UNPROCESSED_STATUS_CODES = new Set([425, 429]);

export function apiErrorMessage(status: number, body: string): string {
  try {
    // Auth routes answer `{message}` without `error`, so both fields are optional here.
    const parsed = ApiErrorResponse.partial().safeParse(JSON.parse(body));
    const text = parsed.success
      ? (parsed.data.message ?? parsed.data.error)
      : undefined;
    if (text) return text;
  } catch {
    // Plain-text bodies fall through to the raw text.
  }
  return body || `Request failed (${String(status)})`;
}

export function isApiWakeStatus(status: number): boolean {
  return WAKE_STATUS_CODES.has(status);
}

export function isApiWakeNetworkError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const name = error.name.toLowerCase();
  const message = error.message.toLowerCase();
  return (
    name === 'typeerror' ||
    name === 'aborterror' ||
    name === 'networkerror' ||
    message.includes('network') ||
    message.includes('failed to fetch') ||
    // expo/fetch puts this in front of whatever text the platform gives.
    message.startsWith('fetch failed') ||
    message.includes('network request failed') ||
    message.includes('timed out') ||
    message.includes('timeout')
  );
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function retryAfterMs(res: Response): number {
  const seconds = Number(
    res.headers.get('retry-after') ?? res.headers.get('x-retry-after') ?? 0
  );
  return Number.isFinite(seconds) ? seconds * 1000 : 0;
}

export class RequestTimeoutError extends Error {
  constructor() {
    super('The server took too long to answer. Check your connection and try again.');
    this.name = 'RequestTimeoutError';
  }
}

function requestTimeoutMs(input: RequestInfo | URL): number {
  const url = input instanceof Request ? input.url : String(input);
  return url.endsWith('/api/v1/collection/import')
    ? IMPORT_TIMEOUT_MS
    : REQUEST_TIMEOUT_MS;
}

/** AbortSignal.any is missing in older browsers, so the two signals are joined by hand. */
async function fetchBefore(
  deadline: number,
  input: RequestInfo | URL,
  init: RequestInit | undefined
): Promise<Response> {
  const caller = init?.signal;
  const controller = new AbortController();
  const timeout = new RequestTimeoutError();
  // React Native's AbortSignal has no `reason`, so remember what ended the request.
  let timedOut = false;
  const cancel = () => controller.abort(caller?.reason);
  if (caller?.aborted) cancel();
  caller?.addEventListener('abort', cancel);
  // Left running once the headers are in, so a reply that stalls halfway fails as well.
  setTimeout(() => {
    timedOut = true;
    controller.abort(timeout);
  }, deadline - Date.now());
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } catch (error) {
    throw timedOut ? timeout : error;
  }
}

/**
 * On cold-start failure (network/gateway), wait for wake and retry once.
 * Pass `readOnly` for POSTs that only read (batch lookups) so they retry like GETs.
 */
export async function fetchWithApiWake(
  input: RequestInfo | URL,
  init?: RequestInit,
  { readOnly = false }: { readOnly?: boolean } = {}
): Promise<Response> {
  const method = (
    init?.method ?? (input instanceof Request ? input.method : 'GET')
  ).toUpperCase();
  const idempotent =
    readOnly || method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
  const deadline = Date.now() + requestTimeoutMs(input);
  const canRetry = () => Date.now() + API_WAKE_RETRY_DELAY_MS < deadline;
  try {
    const res = await fetchBefore(deadline, input, init);
    if (
      !(idempotent
        ? isApiWakeStatus(res.status)
        : UNPROCESSED_STATUS_CODES.has(res.status)) ||
      retryAfterMs(res) > API_WAKE_RETRY_DELAY_MS ||
      !canRetry()
    ) {
      return res;
    }

    await delay(API_WAKE_RETRY_DELAY_MS);
    return fetchBefore(deadline, input, init);
  } catch (error) {
    if (
      !idempotent ||
      init?.signal?.aborted ||
      !canRetry() ||
      !isApiWakeNetworkError(error)
    ) {
      throw error;
    }

    await delay(API_WAKE_RETRY_DELAY_MS);
    return fetchBefore(deadline, input, init);
  }
}
