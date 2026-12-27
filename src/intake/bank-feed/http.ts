/**
 * Bounded HTTPS fetch for SimpleFIN: timeout, response-size cap, no redirects, injectable transport.
 */
import { fail, SaError } from '../../core/errors.ts';
import { safeBankFeedErrorMessage } from './redact.ts';
import type {
  BankFeedHttpRequest,
  BankFeedHttpResponse,
  BankFeedHttpTransport,
  SimpleFinNetworkPolicy,
} from './types.ts';

/** Default SimpleFIN request timeout. */
export const SIMPLEFIN_TIMEOUT_MS = 15_000;
/** Default SimpleFIN response body cap (5 MiB). */
export const SIMPLEFIN_MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

function headerMap(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    out[key.toLowerCase()] = value;
  });
  return out;
}

async function readCappedBody(res: Response, maxBytes: number): Promise<Uint8Array> {
  const declared = res.headers.get('content-length');
  if (declared !== null && /^[0-9]+$/.test(declared) && Number(declared) > maxBytes) {
    fail('INVALID_INPUT', 'SimpleFIN response exceeds the size cap');
  }
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.byteLength > maxBytes) fail('INVALID_INPUT', 'SimpleFIN response exceeds the size cap');
  return buf;
}

async function defaultTransport(request: BankFeedHttpRequest, maxBytes: number): Promise<BankFeedHttpResponse> {
  const res = await fetch(request.url, {
    method: request.method,
    headers: { ...request.headers },
    redirect: 'error',
    signal: request.signal,
  });
  return { status: res.status, headers: headerMap(res.headers), body: await readCappedBody(res, maxBytes) };
}

function timeoutMsOf(policy: SimpleFinNetworkPolicy): number {
  return policy.timeoutMs ?? SIMPLEFIN_TIMEOUT_MS;
}

function maxBytesOf(policy: SimpleFinNetworkPolicy): number {
  return policy.maxResponseBytes ?? SIMPLEFIN_MAX_RESPONSE_BYTES;
}

function transportOf(policy: SimpleFinNetworkPolicy): BankFeedHttpTransport {
  if (policy.transport !== undefined) return policy.transport;
  const maxBytes = maxBytesOf(policy);
  return (request) => defaultTransport(request, maxBytes);
}

/** Issues one SimpleFIN HTTP request with timeout, size cap, and redacted failures. */
export async function simpleFinRequest(
  request: Omit<BankFeedHttpRequest, 'signal'>,
  policy: SimpleFinNetworkPolicy,
): Promise<BankFeedHttpResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMsOf(policy));
  try {
    const response = await transportOf(policy)({ ...request, signal: controller.signal });
    if (response.body.byteLength > maxBytesOf(policy)) {
      fail('INVALID_INPUT', 'SimpleFIN response exceeds the size cap');
    }
    return response;
  } catch (err) {
    if (err instanceof SaError) throw err;
    if (err instanceof Error && err.name === 'AbortError') {
      fail('IO', 'SimpleFIN request timed out');
    }
    fail('IO', `SimpleFIN request failed: ${safeBankFeedErrorMessage(err)}`);
  } finally {
    clearTimeout(timer);
  }
}

/** Builds an HTTP Basic Authorization header from Access URL userinfo without logging it. */
export function basicAuthHeader(username: string, password: string): string {
  return `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`;
}
