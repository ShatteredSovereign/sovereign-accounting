/**
 * Security boundary for the P5 loopback-only `sa ui` local workspace server.
 * Blocks non-loopback binds, DNS rebinding (Host check), cross-site requests (Origin check),
 * missing/invalid CSRF tokens on mutations, and oversized request bodies (FM-001, FM-029).
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { fail, SaError } from '../core/errors.ts';

/** Strict CSP and hardening headers applied to every `sa ui` HTTP response. */
export const UI_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; base-uri 'self'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

/** Default maximum JSON request body size accepted by local UI mutations (2 MiB). */
export const MAX_UI_BODY_BYTES = 2 * 1024 * 1024;
const CSRF_BYTES = 24;
const HTTP_BAD_REQUEST = 400;
const HTTP_FORBIDDEN = 403;
const HTTP_TOO_LARGE = 413;
const MUTATING_METHODS: ReadonlySet<string> = new Set(['POST', 'PUT', 'DELETE', 'PATCH']);

/** Generic JSON error text sent when a failure is not a client-safe SaError. */
export const GENERIC_HTTP_ERROR = 'Request failed';

/**
 * Client-safe HTTP error text. SaError messages are written for people.
 * Unexpected throws become a generic body so stacks never leave the server.
 */
export function httpErrorMessage(err: unknown, generic = GENERIC_HTTP_ERROR): string {
  if (!(err instanceof SaError)) return generic;
  const first = err.message.split('\n')[0];
  if (first === undefined || first === '' || hasStackFrame(first)) return generic;
  return first;
}

function lineHasStackFrame(line: string): boolean {
  const trimmed = line.trimStart();
  return trimmed.startsWith('at ') && trimmed.length > 3;
}

function hasStackFrame(text: string): boolean {
  return text.split('\n').some((line) => lineHasStackFrame(line.endsWith('\r') ? line.slice(0, -1) : line));
}

/** Unexpected throws should be logged server-side; SaError refusals stay client-facing. */
export function shouldLogServerError(err: unknown): boolean {
  return !(err instanceof SaError);
}

function errorTextOf(payload: unknown): string | null {
  if (typeof payload !== 'object' || payload === null || !('error' in payload)) return null;
  const value = (payload as { readonly error: unknown }).error;
  return typeof value === 'string' ? value : null;
}

function clientJsonText(payload: unknown): string {
  const errorText = errorTextOf(payload);
  if (errorText !== null && hasStackFrame(errorText)) {
    return JSON.stringify({ error: GENERIC_HTTP_ERROR });
  }
  return JSON.stringify(payload);
}

/** Parsed JSON body result returned by readJsonBody. */
export type JsonBodyResult =
  | { readonly ok: true; readonly data: Record<string, unknown> }
  | { readonly ok: false; readonly status: number; readonly error: string };

/** Generates a per-session cryptographic CSRF token. */
export function generateCsrfToken(): string {
  return randomBytes(CSRF_BYTES).toString('hex');
}

/** Refuses any non-loopback bind host (enforces 127.0.0.1 only). */
export function assertLoopbackBindHost(host: string): void {
  if (host !== '127.0.0.1') {
    fail('NOT_ALLOWED', `sa ui refuses non-loopback host "${host}"; only 127.0.0.1 is permitted`);
  }
}

/** Validates the Host header against the bound loopback port to block DNS rebinding. */
export function isAllowedHostHeader(hostHeader: string | undefined, port: number): boolean {
  if (hostHeader === undefined) return false;
  const h = hostHeader.trim().toLowerCase();
  const p = String(port);
  return h === `127.0.0.1:${p}` || h === `localhost:${p}`;
}

/** Validates the Origin header when present to block cross-origin browser requests. */
export function isAllowedOriginHeader(originHeader: string | undefined, port: number): boolean {
  if (originHeader === undefined) return true;
  const o = originHeader.trim().toLowerCase();
  const p = String(port);
  return o === `http://127.0.0.1:${p}` || o === `http://localhost:${p}`;
}

/** Constant-time verification of the per-session X-Sovereign-CSRF header. */
export function isValidCsrfToken(provided: string | undefined, expected: string): boolean {
  if (provided === undefined || provided.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(provided, 'utf8'), Buffer.from(expected, 'utf8'));
}

/** Applies UI_SECURITY_HEADERS and sends a JSON payload with the given HTTP status. */
export function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = clientJsonText(payload);
  res.writeHead(status, { ...UI_SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

/** Applies UI_SECURITY_HEADERS and sends a text/HTML/CSS/JS payload. */
export function sendText(res: ServerResponse, status: number, contentType: string, body: string): void {
  res.writeHead(status, { ...UI_SECURITY_HEADERS, 'Content-Type': contentType });
  res.end(body);
}

function headerStr(val: string | string[] | undefined): string | undefined {
  return typeof val === 'string' ? val : undefined;
}

/** Enforces Host, Origin, and (for mutating verbs) CSRF token checks on every request. */
export function enforceRequestSecurity(
  req: IncomingMessage,
  res: ServerResponse,
  port: number,
  csrfToken: string,
): boolean {
  if (!isAllowedHostHeader(req.headers.host, port)) {
    sendJson(res, HTTP_FORBIDDEN, { error: 'Forbidden: invalid Host header (DNS rebinding blocked)' });
    return false;
  }
  if (!isAllowedOriginHeader(headerStr(req.headers.origin), port)) {
    sendJson(res, HTTP_FORBIDDEN, { error: 'Forbidden: cross-origin request blocked' });
    return false;
  }
  const method = (req.method ?? 'GET').toUpperCase();
  if (MUTATING_METHODS.has(method) && !isValidCsrfToken(headerStr(req.headers['x-sovereign-csrf']), csrfToken)) {
    sendJson(res, HTTP_FORBIDDEN, { error: 'Forbidden: missing or invalid CSRF token' });
    return false;
  }
  return true;
}

function parseJsonObjectText(raw: string): JsonBodyResult {
  if (raw === '') return { ok: true, data: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, status: HTTP_BAD_REQUEST, error: 'Malformed JSON body' };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, status: HTTP_BAD_REQUEST, error: 'JSON body must be an object' };
  }
  return { ok: true, data: parsed as Record<string, unknown> };
}

/** Reads a bounded UTF-8 JSON request body, failing closed if it exceeds maxBytes. */
export function readJsonBody(req: IncomingMessage, maxBytes = MAX_UI_BODY_BYTES): Promise<JsonBodyResult> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const finish = (result: JsonBodyResult): void => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    req.on('data', (chunk: Buffer) => {
      total += chunk.byteLength;
      if (total > maxBytes) finish({ ok: false, status: HTTP_TOO_LARGE, error: 'Request body exceeds size cap' });
      else if (!settled) chunks.push(chunk);
    });
    req.on('end', () => { finish(parseJsonObjectText(Buffer.concat(chunks).toString('utf8').trim())); });
    req.on('error', () => { finish({ ok: false, status: HTTP_BAD_REQUEST, error: 'Request stream error' }); });
  });
}

export { CPA_PRESENTATION_CSS, CPA_PRESENTATION_JS } from './cpa-presentation.ts';
