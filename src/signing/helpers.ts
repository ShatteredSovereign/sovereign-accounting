/**
 * Self-contained security & atomic persistence helpers for `src/signing/`.
 * Produces byte-for-byte identical canonical JSON to `sovereign-tax-prep` so keyfiles
 * and sign-off ledgers are 100% interoperable across both apps.
 */
import { existsSync, statSync } from 'node:fs';
import { readRegularFileSync, writeAtomicFile } from '../backup/fs-safe.ts';
import { fail } from '../core/errors.ts';

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_JSON_DEPTH = 32;

const ALLOWED_CTRL: ReadonlySet<number> = new Set([0x09, 0x0a, 0x0d]);
const FORBIDDEN_SPECIAL: ReadonlySet<number> = new Set([
  0x7f, 0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0xfeff,
]);

function isForbiddenCodePoint(c: number): boolean {
  if (c <= 0x1f) return !ALLOWED_CTRL.has(c);
  if (c >= 0x202a && c <= 0x202e) return true;
  if (c >= 0x2066 && c <= 0x2069) return true;
  return FORBIDDEN_SPECIAL.has(c);
}

function hasInvisibleOrBidi(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    if (isForbiddenCodePoint(text.charCodeAt(i))) return true;
  }
  return false;
}

/** Rejects invisible Unicode, bidi overrides, and control characters (FM-012). */
export function assertVisibleText(text: string, label: string): string {
  if (hasInvisibleOrBidi(text)) {
    fail('INVALID_INPUT', `${label} contains invisible, bidi, or control characters.`);
  }
  return text;
}

function walkObjectKeys(record: Record<string, unknown>, depth: number): void {
  for (const key of Object.keys(record)) {
    if (FORBIDDEN_KEYS.has(key)) {
      fail('INVALID_INPUT', `Forbidden JSON key detected: ${key}`);
    }
    walkSafeJson(record[key], depth + 1);
  }
}

function walkSafeJson(value: unknown, depth: number): void {
  if (depth > MAX_JSON_DEPTH) fail('INVALID_INPUT', 'JSON nesting depth exceeds safety limit.');
  if (value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) walkSafeJson(item, depth + 1);
    return;
  }
  walkObjectKeys(value as Record<string, unknown>, depth);
}

/** Rejects prototype-pollution keys (__proto__, constructor, prototype) recursively (FM-014). */
export function assertSafeJsonObject(value: unknown): void {
  walkSafeJson(value, 0);
}

/** Produces deterministic RFC 8785-style canonical JSON with recursively sorted object keys. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

const DEFAULT_MAX_BYTES = 1_048_576;

/** Reads a regular UTF-8 file up to maxBytes (rejecting symlinks), or returns null if missing. */
export function readSafeTextOrNull(filePath: string, maxBytes: number = DEFAULT_MAX_BYTES): string | null {
  if (!existsSync(filePath)) return null;
  const st = statSync(filePath);
  if (st.size > maxBytes) {
    fail('INVALID_INPUT', `File exceeds maximum allowed size of ${String(maxBytes)} bytes.`);
  }
  return readRegularFileSync(filePath).toString('utf8');
}

/** Writes pretty-printed JSON atomically via temp file + fsync + rename (FM-006). */
export function writeJsonAtomic(filePath: string, data: unknown): void {
  writeAtomicFile(filePath, `${JSON.stringify(data, null, 2)}\n`);
}
