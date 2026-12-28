/**
 * Canonical JSON, following RFC 8785 (JCS) for the value types the journal uses.
 *
 * The hash chain hashes this text, so the same logical value must always give the same bytes.
 * Deliberate restrictions beyond the RFC:
 * - only safe integers are allowed as numbers. Fractions are refused, so a float can never sneak
 *   into hashed content; money travels as a string of cents.
 * - undefined, functions, symbols, bigint, Dates and class instances are refused instead of being
 *   dropped or converted, because a silent conversion would change what was hashed.
 */
import { fail } from './errors.ts';

/** A JSON value that canonical JSON accepts: null, booleans, safe integers, strings, arrays and plain objects of these. Floats, bigint and class instances are refused. */
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** Serialize a value to canonical JSON (RFC 8785 for the types used here): sorted keys, no whitespace, same bytes for the same value. Throws SaError INVALID_INPUT for anything Json does not allow. */
export function canonicalize(value: unknown): string {
  return write(value, 0);
}

/** Accept a journal payload only after canonical JSON has checked every field. */
export function asJournalJson(value: unknown): Json {
  canonicalize(value);
  return value as Json;
}

const MAX_DEPTH = 64;

function writeNumber(value: number): string {
  if (!Number.isSafeInteger(value)) fail('INVALID_INPUT', `only safe integers can be canonicalized, got ${value}`);
  return Object.is(value, -0) ? '0' : String(value);
}

function writePrimitive(value: unknown): string | null {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') return writeNumber(value);
  return null;
}

function write(value: unknown, depth: number): string {
  if (depth > MAX_DEPTH) fail('INVALID_INPUT', 'value is nested too deeply to canonicalize');
  const prim = writePrimitive(value);
  if (prim !== null) return prim;
  if (typeof value === 'object' && value !== null) {
    return Array.isArray(value) ? writeArray(value, depth) : writeObject(value, depth);
  }
  return fail('INVALID_INPUT', `cannot canonicalize a value of type ${typeof value}`);
}

function writeArray(items: unknown[], depth: number): string {
  return '[' + items.map((v) => write(v, depth + 1)).join(',') + ']';
}

function writeObject(obj: object, depth: number): string {
  const proto: unknown = Object.getPrototypeOf(obj);
  if (proto !== Object.prototype && proto !== null) fail('INVALID_INPUT', 'only plain objects can be canonicalized');
  const record = obj as Record<string, unknown>;
  // Default sort compares UTF-16 code units, which is the order RFC 8785 requires.
  const keys = Object.keys(record).sort();
  const parts = keys.map((k) => {
    const v = record[k];
    if (v === undefined) fail('INVALID_INPUT', `property "${k}" is undefined; use null`);
    return JSON.stringify(k) + ':' + write(v, depth + 1);
  });
  return '{' + parts.join(',') + '}';
}
