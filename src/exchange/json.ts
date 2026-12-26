/**
 * Untrusted-JSON intake for Sovereign Portable Exchange files: bounded parsing, prototype-pollution
 * key stripping (FM-014) and canonical deterministic serialization for the integrity hash.
 */
import { createHash } from 'node:crypto';
import { SaError } from '../core/errors.ts';
import type { ExchangeJson } from './types.ts';

/** Largest exchange file accepted, in UTF-16 code units (about 64 MiB of text). */
export const MAX_EXCHANGE_CHARS = 64 * 1024 * 1024;
const MAX_DEPTH = 64;
const POLLUTION_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

/** A plain JSON object with a null prototype, so untrusted keys can never reach Object.prototype. */
export type SafeObject = Record<string, ExchangeJson>;

/** Creates an empty null-prototype object. */
export function safeObject(): SafeObject {
  return Object.create(null) as SafeObject;
}

/** Sets an own enumerable property without invoking any prototype setter (FM-014). */
export function setField(target: Record<string, ExchangeJson>, key: string, value: ExchangeJson): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

/**
 * Views a validated JSON object as a typed exchange record. Validation happens before this call;
 * the view keeps unknown additive fields, which the record types allow callers to read back.
 */
export function viewAs(value: object): never {
  return value as never;
}

/** Throws the exchange refusal error (SaError INVALID_INPUT) with a clear message. */
export function refuse(message: string): never {
  throw new SaError('INVALID_INPUT', message);
}

/** True for non-null, non-array objects. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

interface ScrubState {
  stripped: number;
  nodes: number;
}

function scrubPrimitive(value: unknown): ExchangeJson | undefined {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value !== 'number') return undefined;
  if (!Number.isFinite(value)) refuse('exchange file contains a non-finite number');
  return value;
}

function scrubObject(value: Record<string, unknown>, depth: number, state: ScrubState): SafeObject {
  const out = safeObject();
  for (const key of Object.keys(value)) {
    if (POLLUTION_KEYS.has(key)) {
      state.stripped += 1;
      continue;
    }
    setField(out, key, scrub(value[key], depth + 1, state));
  }
  return out;
}

function scrub(value: unknown, depth: number, state: ScrubState): ExchangeJson {
  state.nodes += 1;
  if (depth > MAX_DEPTH) refuse('exchange file is nested deeper than ' + String(MAX_DEPTH) + ' levels');
  const prim = scrubPrimitive(value);
  if (prim !== undefined) return prim;
  if (Array.isArray(value)) return value.map((v: unknown) => scrub(v, depth + 1, state));
  if (!isRecord(value)) refuse('exchange file contains a value that is not JSON');
  return scrubObject(value, depth, state);
}

/** Parses exchange JSON text with size and depth caps, stripping prototype-pollution keys. */
export function parseExchangeJson(raw: unknown): { value: ExchangeJson; strippedKeys: number } {
  if (typeof raw !== 'string') refuse('exchange input must be JSON text');
  if (raw.length > MAX_EXCHANGE_CHARS) refuse(`exchange file is larger than ${MAX_EXCHANGE_CHARS} characters`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw);
  } catch {
    // intentional-fallback: a SyntaxError from JSON.parse is reported as a refusal, never swallowed as success
    refuse('exchange file is not valid JSON');
  }
  const state: ScrubState = { stripped: 0, nodes: 0 };
  return { value: scrub(parsed, 0, state), strippedKeys: state.stripped };
}

function canonicalNumber(value: number): string {
  // JSON.stringify uses the ES Number::toString form that RFC 8785 requires, so future additive
  // fields carrying fractions still hash deterministically. Money never uses JSON numbers here.
  return Object.is(value, -0) ? '0' : JSON.stringify(value);
}

function canonical(value: ExchangeJson, depth: number): string {
  if (depth > MAX_DEPTH + 1) refuse('exchange value is nested too deeply to canonicalize');
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') return canonicalNumber(value);
  if (Array.isArray(value)) return '[' + value.map((v) => canonical(v, depth + 1)).join(',') + ']';
  const keys = Object.keys(value).sort();
  const parts = keys.map((k) => JSON.stringify(k) + ':' + canonical(value[k] as ExchangeJson, depth + 1));
  return '{' + parts.join(',') + '}';
}

/** Canonical JSON (RFC 8785 key order and number form) of an exchange value. */
export function canonicalExchangeJson(value: ExchangeJson): string {
  return canonical(value, 0);
}

/** Lowercase hex SHA-256 of UTF-8 text. */
export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** Integrity hash of an envelope object: SHA-256 over canonical JSON without `integritySha256`. */
export function computeIntegrity(envelope: SafeObject): string {
  const copy = safeObject();
  for (const key of Object.keys(envelope)) {
    if (key !== 'integritySha256') setField(copy, key, envelope[key] as ExchangeJson);
  }
  return sha256Hex(canonicalExchangeJson(copy));
}

/** Deep copy of a scrubbed JSON value into ordinary objects (safe: keys were already filtered). */
export function toPlainJson(value: ExchangeJson): ExchangeJson {
  if (Array.isArray(value)) return value.map(toPlainJson);
  if (typeof value !== 'object' || value === null) return value;
  const out: Record<string, ExchangeJson> = {};
  for (const key of Object.keys(value)) {
    setField(out, key, toPlainJson(value[key] as ExchangeJson));
  }
  return out;
}

/** Copies every own key of a JSON-like object into a fresh null-prototype object. */
export function copyFields(source: object): SafeObject {
  const out = safeObject();
  const record: SafeObject = viewAs(source);
  for (const key of Object.keys(source)) setField(out, key, record[key] as ExchangeJson);
  return out;
}
