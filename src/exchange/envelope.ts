/**
 * Envelope header checks, sealing (integrity hash) and opening (hash verification) for
 * Sovereign Portable Exchange v1.x files.
 */
import { timingSafeEqual } from 'node:crypto';
import { computeIntegrity, isRecord, refuse, safeObject, setField, type SafeObject } from './json.ts';
import { isIsoDate, readString } from './validate.ts';
import { EXCHANGE_FORMAT, EXCHANGE_PRODUCER_APP, EXCHANGE_SCHEMA_MAJOR, type ExchangeJson, type ExchangeKind } from './types.ts';

const SHA256_RE = /^[0-9a-f]{64}$/;
const MIN_FISCAL_YEAR = 1900;
const MAX_FISCAL_YEAR = 9999;
const MAX_PRODUCER_APP_CHARS = 200;
const MAX_SHORT_CHARS = 100;
const MAX_ENTITY_NAME_CHARS = 500;
const POLLUTION_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);
const TIMESTAMP_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,9})?Z$/;

/** Header fields a writer supplies. */
export interface SealHeader {
  readonly schemaMinor: number;
  readonly producerApp?: string;
  readonly producerVersion: string;
  readonly kind: ExchangeKind;
  readonly exportedAt: string;
  readonly fiscalYear: number;
  readonly entityName: string;
  readonly extensions?: Readonly<Record<string, ExchangeJson>>;
}

function describe(value: unknown): string {
  return typeof value === 'string' ? value : typeof value;
}

function checkTimestamp(value: unknown, label: string): void {
  if (typeof value !== 'string' || !TIMESTAMP_RE.test(value) || !isIsoDate(value.slice(0, 10))) {
    refuse(`${label} must be a UTC ISO-8601 timestamp such as 2026-12-31T00:00:00Z`);
  }
}

function checkFiscalYear(value: unknown): void {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < MIN_FISCAL_YEAR || value > MAX_FISCAL_YEAR) {
    refuse('fiscalYear must be a four-digit year');
  }
}

function checkMinor(value: unknown): void {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    refuse('schemaMinor must be a non-negative integer');
  }
}

/** Builds and seals an envelope around a core payload, computing `integritySha256`. */
export function sealEnvelope(header: SealHeader, core: SafeObject): SafeObject {
  checkMinor(header.schemaMinor);
  checkTimestamp(header.exportedAt, 'exportedAt');
  checkFiscalYear(header.fiscalYear);
  const env = safeObject();
  env['format'] = EXCHANGE_FORMAT;
  env['schemaMajor'] = EXCHANGE_SCHEMA_MAJOR;
  env['schemaMinor'] = header.schemaMinor;
  env['producerApp'] = header.producerApp ?? EXCHANGE_PRODUCER_APP;
  env['producerVersion'] = header.producerVersion;
  env['kind'] = header.kind;
  env['exportedAt'] = header.exportedAt;
  env['fiscalYear'] = header.fiscalYear;
  env['entityName'] = header.entityName;
  env['currency'] = 'USD';
  env['core'] = core;
  if (header.extensions !== undefined) env['extensions'] = normalizeExtensions(header.extensions);
  readString(env, 'producerVersion', 'envelope', MAX_SHORT_CHARS);
  readString(env, 'entityName', 'envelope', MAX_ENTITY_NAME_CHARS);
  env['integritySha256'] = computeIntegrity(env);
  return env;
}

function normalizeExtensions(value: unknown): SafeObject {
  if (!isRecord(value)) refuse('extensions must be an object');
  const out = safeObject();
  for (const key of Object.keys(value)) {
    if (POLLUTION_KEYS.has(key)) continue;
    setField(out, key, JSON.parse(JSON.stringify(value[key] ?? null)) as ExchangeJson);
  }
  return out;
}

function checkMajor(value: unknown): void {
  if (value === EXCHANGE_SCHEMA_MAJOR) return;
  const shown = typeof value === 'number' || typeof value === 'string' ? String(value) : typeof value;
  refuse(
    `incompatible exchange schemaMajor ${shown}: this version reads Sovereign Portable Exchange schemaMajor 1 only. ` +
      'A file with a different major version needs a release that supports it; ask the sender to export in schemaMajor 1 format.',
  );
}

function hashesMatch(expected: string, actual: string): boolean {
  return timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(actual, 'hex'));
}

function checkIntegrity(env: SafeObject): void {
  const stored = env['integritySha256'];
  if (typeof stored !== 'string' || !SHA256_RE.test(stored)) refuse('integritySha256 must be 64 lowercase hex characters');
  if (!hashesMatch(stored, computeIntegrity(env))) {
    refuse('integrity check failed: integritySha256 does not match the file contents (the file was changed or corrupted in transit)');
  }
}

function checkIdentity(env: SafeObject, expectedKind: ExchangeKind): void {
  if (env['format'] !== EXCHANGE_FORMAT) refuse('not a Sovereign Portable Exchange file: format must be \'' + EXCHANGE_FORMAT + '\'');
  checkMajor(env['schemaMajor']);
  checkMinor(env['schemaMinor']);
  if (env['kind'] !== expectedKind) refuse('expected a \'' + expectedKind + '\' file, got kind \'' + describe(env['kind']) + '\'');
}

function checkMetadata(env: SafeObject): void {
  readString(env, 'producerApp', 'envelope', MAX_PRODUCER_APP_CHARS);
  readString(env, 'producerVersion', 'envelope', MAX_SHORT_CHARS);
  readString(env, 'entityName', 'envelope', MAX_ENTITY_NAME_CHARS);
  checkTimestamp(env['exportedAt'], 'exportedAt');
  checkFiscalYear(env['fiscalYear']);
  if (env['currency'] !== 'USD') refuse('currency must be USD in schemaMajor 1');
  if (env['extensions'] !== undefined && !isRecord(env['extensions'])) refuse('extensions must be an object');
}

/** Checks the envelope header and verifies `integritySha256`; returns the envelope object. */
export function openEnvelope(value: ExchangeJson, expectedKind: ExchangeKind, warnings: string[]): SafeObject {
  if (!isRecord(value)) refuse('exchange file must be a JSON object');
  const env: SafeObject = value;
  checkIdentity(env, expectedKind);
  checkIntegrity(env);
  checkMetadata(env);
  const minor = env['schemaMinor'];
  if (typeof minor === 'number' && minor > 0) warnings.push('file uses schemaMinor ' + String(minor) + '; this reader knows minor 0 and preserved all unknown additive fields');
  return env;
}
