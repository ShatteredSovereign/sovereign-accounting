/**
 * Strict parser & validator for sovereign.gl-batch.v1 and sovereign.gl-journal.v1.
 * Enforces integer-cent conservation (FM-018, FM-023, FM-029), calendar-valid ISO
 * dates, prototype-pollution rejection (FM-014), and RFC 8785 SHA-256 sealing.
 */
import { canonicalize, type Json } from '../core/canonical.ts';
import { fail } from '../core/errors.ts';
import { sha256, toHex } from '../core/hash.ts';

/** Canonical multi-entry GL batch contract tag. */
export const GL_BATCH_CONTRACT = 'sovereign.gl-batch.v1' as const;

/** Single-entry GL journal contract tag emitted by sovereign-payroll. */
export const GL_JOURNAL_CONTRACT = 'sovereign.gl-journal.v1' as const;

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const NON_NEG_INT_RE = /^\d+$/;
const MAX_NESTING_DEPTH = 32;

/** Validated single debit or credit line in integer cents. */
export interface NormalizedGlLine {
  readonly accountCode: string;
  readonly accountName: string;
  readonly debitCents: bigint;
  readonly creditCents: bigint;
  readonly memo?: string;
}

/** Validated balanced double-entry journal entry. */
export interface NormalizedGlEntry {
  readonly idempotencyKey: string;
  readonly date: string;
  readonly reference: string;
  readonly memo: string;
  readonly lines: readonly NormalizedGlLine[];
  readonly totalDebitsCents: bigint;
  readonly totalCreditsCents: bigint;
}

/** Validated canonical GL batch ready for posting into Books. */
export interface NormalizedGlBatch {
  readonly contract: typeof GL_BATCH_CONTRACT;
  readonly sourceModule: string;
  readonly batchId: string;
  readonly sealSha256: string;
  readonly entries: readonly NormalizedGlEntry[];
  readonly totalDebitsCents: bigint;
  readonly totalCreditsCents: bigint;
}

function assertSafeRecord(obj: Record<string, unknown>, depth: number): void {
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_KEYS.has(key)) fail('INVALID_INPUT', `Forbidden key in GL batch payload: ${key}`);
    assertSafeObjectTree(obj[key], depth + 1);
  }
}

function assertSafeObjectTree(value: unknown, depth = 0): void {
  if (depth > MAX_NESTING_DEPTH) fail('INVALID_INPUT', 'GL batch JSON exceeds maximum nesting depth');
  if (value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) assertSafeObjectTree(item, depth + 1);
    return;
  }
  assertSafeRecord(value as Record<string, unknown>, depth);
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    fail('INVALID_INPUT', `${label} must be a JSON object`);
  }
  return value as Record<string, unknown>;
}

function reqNonEmptyString(obj: Record<string, unknown>, key: string, label: string): string {
  const val = obj[key];
  if (typeof val !== 'string' || val.trim().length === 0) {
    fail('INVALID_INPUT', `${label}.${key} must be a non-empty string`);
  }
  return val.trim();
}

function optString(obj: Record<string, unknown>, key: string): string | undefined {
  const val = obj[key];
  if (val === undefined || val === null) return undefined;
  if (typeof val !== 'string') fail('INVALID_INPUT', `${key} must be a string when present`);
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseNumberCents(value: number, label: string): bigint {
  if (!Number.isSafeInteger(value) || value < 0) {
    fail('INVALID_INPUT', `${label} must be a non-negative safe integer`);
  }
  return BigInt(value);
}

function parseNonNegativeCents(value: unknown, label: string): bigint {
  if (typeof value === 'bigint') {
    if (value < 0n) fail('INVALID_INPUT', `${label} must be non-negative`);
    return value;
  }
  if (typeof value === 'number') return parseNumberCents(value, label);
  if (typeof value === 'string' && NON_NEG_INT_RE.test(value.trim())) return BigInt(value.trim());
  fail('INVALID_INPUT', `${label} must be a non-negative integer cent amount`);
}

function parseIsoDateStrict(raw: string, label: string): string {
  const m = ISO_DATE_RE.exec(raw);
  if (m === null) fail('INVALID_INPUT', `${label} must be an ISO YYYY-MM-DD date`);
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() + 1 !== month || dt.getUTCDate() !== day) {
    fail('INVALID_INPUT', `${label} is not a valid calendar date: ${raw}`);
  }
  return raw;
}

function parseLine(raw: unknown, entryIdx: number, lineIdx: number): NormalizedGlLine {
  const label = `entries[${entryIdx}].lines[${lineIdx}]`;
  const obj = asRecord(raw, label);
  const accountCode = reqNonEmptyString(obj, 'accountCode', label);
  const accountName = optString(obj, 'accountName') ?? `Account ${accountCode}`;
  const debitCents = parseNonNegativeCents(obj['debitCents'], `${label}.debitCents`);
  const creditCents = parseNonNegativeCents(obj['creditCents'], `${label}.creditCents`);
  if (debitCents > 0n && creditCents > 0n) {
    fail('INVALID_INPUT', `${label} cannot have both debitCents and creditCents > 0`);
  }
  if (debitCents === 0n && creditCents === 0n) {
    fail('INVALID_INPUT', `${label} must have either debitCents or creditCents > 0`);
  }
  const memo = optString(obj, 'memo');
  return memo !== undefined
    ? { accountCode, accountName, debitCents, creditCents, memo }
    : { accountCode, accountName, debitCents, creditCents };
}

function verifyDeclaredTotals(
  obj: Record<string, unknown>,
  computedDr: bigint,
  computedCr: bigint,
  label: string,
): void {
  if (obj['totalDebitsCents'] !== undefined) {
    const declaredDr = parseNonNegativeCents(obj['totalDebitsCents'], `${label}.totalDebitsCents`);
    if (declaredDr !== computedDr) {
      fail('UNBALANCED', `${label}.totalDebitsCents (${declaredDr}) does not match line sum (${computedDr})`);
    }
  }
  if (obj['totalCreditsCents'] !== undefined) {
    const declaredCr = parseNonNegativeCents(obj['totalCreditsCents'], `${label}.totalCreditsCents`);
    if (declaredCr !== computedCr) {
      fail('UNBALANCED', `${label}.totalCreditsCents (${declaredCr}) does not match line sum (${computedCr})`);
    }
  }
}

function parseEntry(raw: unknown, idx: number): NormalizedGlEntry {
  const label = `entries[${idx}]`;
  const obj = asRecord(raw, label);
  const idempotencyKey = reqNonEmptyString(obj, 'idempotencyKey', label);
  const dateRaw = optString(obj, 'date') ?? optString(obj, 'entryDate') ?? '';
  const date = parseIsoDateStrict(dateRaw, `${label}.date`);
  const memo = reqNonEmptyString(obj, 'memo', label);
  const reference = optString(obj, 'reference') ?? idempotencyKey;
  const rawLines = obj['lines'];
  if (!Array.isArray(rawLines) || rawLines.length < 2) {
    fail('INVALID_INPUT', `${label}.lines must contain at least 2 balanced lines`);
  }
  const lines = rawLines.map((l, li) => parseLine(l, idx, li));
  const totalDebitsCents = lines.reduce((acc, l) => acc + l.debitCents, 0n);
  const totalCreditsCents = lines.reduce((acc, l) => acc + l.creditCents, 0n);
  if (totalDebitsCents === 0n || totalDebitsCents !== totalCreditsCents) {
    fail('UNBALANCED', `${label} (${idempotencyKey}) is unbalanced: debits=${totalDebitsCents} credits=${totalCreditsCents}`);
  }
  verifyDeclaredTotals(obj, totalDebitsCents, totalCreditsCents, label);
  return { idempotencyKey, date, reference, memo, lines, totalDebitsCents, totalCreditsCents };
}

/** Builds the canonical JSON representation used for RFC 8785 sealing and source archival. */
export function serializeBatchForSeal(sourceModule: string, entries: readonly NormalizedGlEntry[]): Json {
  return {
    contract: GL_BATCH_CONTRACT,
    sourceModule,
    entries: entries.map((e) => ({
      idempotencyKey: e.idempotencyKey,
      date: e.date,
      reference: e.reference,
      memo: e.memo,
      totalDebitsCents: e.totalDebitsCents.toString(),
      totalCreditsCents: e.totalCreditsCents.toString(),
      lines: e.lines.map((l) => ({
        accountCode: l.accountCode,
        accountName: l.accountName,
        debitCents: l.debitCents.toString(),
        creditCents: l.creditCents.toString(),
        ...(l.memo !== undefined ? { memo: l.memo } : {}),
      })),
    })),
  };
}

function decodeRawPayload(payload: unknown): Record<string, unknown> {
  let parsed: unknown = payload;
  if (typeof payload === 'string') {
    try {
      parsed = JSON.parse(payload);
    } catch (err) {
      fail('INVALID_INPUT', `Malformed GL batch JSON: ${(err as Error).message}`);
    }
  }
  assertSafeObjectTree(parsed);
  return asRecord(parsed, 'GL batch payload');
}

function extractRawEntries(obj: Record<string, unknown>): {
  readonly sourceModule: string;
  readonly rawEntries: readonly unknown[];
} {
  const tag = optString(obj, 'contract') ?? optString(obj, 'schemaVersion');
  if (tag === GL_JOURNAL_CONTRACT) {
    return { sourceModule: optString(obj, 'sourceModule') ?? 'sovereign.payroll.v1', rawEntries: [obj] };
  }
  if (tag !== GL_BATCH_CONTRACT) {
    fail(
      'INVALID_INPUT',
      `Unsupported GL batch contract: expected "${GL_BATCH_CONTRACT}" or "${GL_JOURNAL_CONTRACT}", got "${tag ?? 'missing'}"`,
    );
  }
  if (obj['balanced'] === false) {
    fail('UNBALANCED', 'GL batch payload explicitly declares balanced=false');
  }
  const rawEntries = obj['entries'];
  if (!Array.isArray(rawEntries) || rawEntries.length === 0) {
    fail('INVALID_INPUT', 'GL batch entries must be a non-empty array');
  }
  return { sourceModule: optString(obj, 'sourceModule') ?? 'unknown', rawEntries };
}

/**
 * Parses and strictly validates a `sovereign.gl-batch.v1` or `sovereign.gl-journal.v1`
 * payload, computing its canonical RFC 8785 SHA-256 seal.
 */
export function parseGlBatchPayload(payload: unknown): NormalizedGlBatch {
  const obj = decodeRawPayload(payload);
  const { sourceModule, rawEntries } = extractRawEntries(obj);
  const entries = rawEntries.map((e, i) => parseEntry(e, i));
  const totalDebitsCents = entries.reduce((acc, e) => acc + e.totalDebitsCents, 0n);
  const totalCreditsCents = entries.reduce((acc, e) => acc + e.totalCreditsCents, 0n);
  verifyDeclaredTotals(obj, totalDebitsCents, totalCreditsCents, 'batch');
  const sealSha256 = toHex(sha256(canonicalize(serializeBatchForSeal(sourceModule, entries))));
  const batchId = `glb:${sealSha256.slice(0, 16)}`;
  return {
    contract: GL_BATCH_CONTRACT,
    sourceModule,
    batchId,
    sealSha256,
    entries,
    totalDebitsCents,
    totalCreditsCents,
  };
}
