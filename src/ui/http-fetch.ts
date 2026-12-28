/**
 * Timed HTTP helpers for user-initiated update and feedback requests.
 * Callers pass an optional fetcher so unit tests never touch the network.
 */

export const DEFAULT_HTTP_TIMEOUT_MS = 8000;
const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const MAX_DOWNLOAD_BYTES = 200 * 1024 * 1024;

/** Minimal response used by update/feedback code. */
export interface TimedResponse {
  readonly status: number;
  readonly url: string;
  readonly headers: { get(name: string): string | null };
  readonly text: () => Promise<string>;
  readonly arrayBuffer: () => Promise<ArrayBuffer>;
}

/** Injectable GET/POST. */
export type TimedFetcher = (
  url: string,
  init: {
    readonly method: 'GET' | 'POST';
    readonly headers: Readonly<Record<string, string>>;
    readonly body?: string;
    readonly signal: AbortSignal;
    readonly redirect: 'follow' | 'error';
  },
) => Promise<TimedResponse>;

const defaultFetcher: TimedFetcher = (url, init) =>
  fetch(url, {
    method: init.method,
    headers: init.headers,
    signal: init.signal,
    redirect: init.redirect,
    ...(init.body === undefined ? {} : { body: init.body }),
  });

function abortError(timeoutMs: number): Error {
  return new Error(`request timed out after ${String(timeoutMs)}ms`);
}

function fetcherInit(
  init: {
    readonly method: 'GET' | 'POST';
    readonly headers?: Readonly<Record<string, string>>;
    readonly body?: string;
    readonly redirect?: 'follow' | 'error';
  },
  signal: AbortSignal,
): Parameters<TimedFetcher>[1] {
  return {
    method: init.method,
    headers: init.headers ?? {},
    ...(init.body === undefined ? {} : { body: init.body }),
    signal,
    redirect: init.redirect ?? 'follow',
  };
}

function rethrowTimed(err: unknown, aborted: boolean, timeoutMs: number): never {
  if (aborted) throw abortError(timeoutMs);
  if (err instanceof Error) throw err;
  throw new Error('network error');
}

/** GET or POST with a hard timeout. Throws on network failure or timeout. */
export async function timedRequest(
  url: string,
  init: {
    readonly method: 'GET' | 'POST';
    readonly headers?: Readonly<Record<string, string>>;
    readonly body?: string;
    readonly timeoutMs?: number;
    readonly redirect?: 'follow' | 'error';
    readonly fetcher?: TimedFetcher;
  },
): Promise<TimedResponse> {
  const timeoutMs = init.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);
  try {
    const fetcher = init.fetcher ?? defaultFetcher;
    return await fetcher(url, fetcherInit(init, controller.signal));
  } catch (err) {
    rethrowTimed(err, controller.signal.aborted, timeoutMs);
  } finally {
    clearTimeout(timer);
  }
}

/** Reads a text body and refuses oversized responses. */
export async function readTextLimited(response: TimedResponse, maxBytes = MAX_TEXT_BYTES): Promise<string> {
  const text = await response.text();
  if (Buffer.byteLength(text, 'utf8') > maxBytes) throw new Error('response was too large');
  return text;
}

/** Reads a binary body and refuses oversized downloads. */
export async function readBytesLimited(response: TimedResponse, maxBytes = MAX_DOWNLOAD_BYTES): Promise<Buffer> {
  const buf = Buffer.from(await response.arrayBuffer());
  if (buf.byteLength > maxBytes) throw new Error('download was too large');
  return buf;
}
