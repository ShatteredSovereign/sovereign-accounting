/**
 * Opt-in local JSONL diagnostic logger for `sa ui`.
 * Strictly disabled by default; refuses symlink targets (FM-031) and redacts secrets.
 */

import { appendFileSync, lstatSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

/** Supported structured diagnostic event kinds for `sa ui`. */
export type UiDebugEventKind =
  | 'click'
  | 'input_change'
  | 'form_submit'
  | 'file_import'
  | 'shortcut'
  | 'nav'
  | 'api'
  | 'client_error';

const ALLOWED_KINDS = new Set<UiDebugEventKind>([
  'click',
  'input_change',
  'form_submit',
  'file_import',
  'shortcut',
  'nav',
  'api',
  'client_error',
]);

const REDACTED_KEYS = ['csrf', 'token', 'password', 'secret', 'key', 'authorization'];
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_DEBUG_STRING_LEN = 512;
const LOG_FILE_MODE = 0o600;

/** Local JSONL diagnostic writer handle returned when debug logging is opted in. */
export interface UiDebugLogger {
  readonly enabled: boolean;
  readonly path: string | null;
  record(kind: UiDebugEventKind, payload: Record<string, unknown>): void;
}

/** Validate whether a client-submitted debug event kind is in the allowlist. */
export function isValidDebugEventKind(value: unknown): value is UiDebugEventKind {
  return typeof value === 'string' && ALLOWED_KINDS.has(value as UiDebugEventKind);
}

function assertNotSymlink(targetPath: string): void {
  try {
    const st = lstatSync(targetPath);
    if (st.isSymbolicLink()) {
      throw new Error(`Refusing to write debug log to symlink target: ${targetPath}`);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err;
    }
  }
}

function isSensitiveKey(lowerKey: string): boolean {
  return REDACTED_KEYS.some((needle) => lowerKey.includes(needle));
}

function sanitizeValue(value: unknown): unknown {
  if (typeof value === 'string') {
    return value.length > MAX_DEBUG_STRING_LEN ? `${value.slice(0, MAX_DEBUG_STRING_LEN)}…` : value;
  }
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) {
    return value;
  }
  return undefined;
}

function sanitizePayload(payload: Record<string, unknown>): Record<string, unknown> {
  const entries: Array<[string, unknown]> = [];
  for (const [rawKey, rawVal] of Object.entries(payload)) {
    if (FORBIDDEN_KEYS.has(rawKey)) continue;
    if (isSensitiveKey(rawKey.toLowerCase())) {
      entries.push([rawKey, '[REDACTED]']);
      continue;
    }
    const cleanVal = sanitizeValue(rawVal);
    if (cleanVal !== undefined) entries.push([rawKey, cleanVal]);
  }
  return Object.fromEntries(entries);
}

/** Write an unexpected server error stack to stderr and the opt-in debug log. */
export function logUiServerError(logger: UiDebugLogger | null, err: unknown): void {
  const stack = err instanceof Error ? (err.stack ?? `${err.name}: ${err.message}`) : 'non-error throw';
  process.stderr.write(`${stack}\n`);
  logger?.record('api', { serverError: true, stack });
}

/** Create an opt-in JSONL diagnostic logger when an explicit file path is provided. */
export function createUiDebugLogger(filePath?: string): UiDebugLogger | null {
  if (!filePath || filePath.trim().length === 0) return null;
  const resolved = resolve(filePath.trim());
  const parent = dirname(resolved);
  assertNotSymlink(parent);
  mkdirSync(parent, { recursive: true });
  assertNotSymlink(resolved);
  return {
    enabled: true,
    path: resolved,
    record(kind: UiDebugEventKind, payload: Record<string, unknown>): void {
      assertNotSymlink(resolved);
      const line = JSON.stringify({ ts: new Date().toISOString(), kind, ...sanitizePayload(payload) });
      appendFileSync(resolved, `${line}\n`, { encoding: 'utf8', mode: LOG_FILE_MODE });
    },
  };
}
