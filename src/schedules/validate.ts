/**
 * Strict numeric, date, and balanced-JE validators for CPA schedules (FM-023, FM-029).
 */
import { fail } from '../core/errors.ts';
import { assertCents } from '../core/money.ts';
import type { ScheduleJeLine, ScheduleJeProposal } from './types.ts';

const ISO_DATE_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const INT_STR_RE = /^-?[0-9]{1,16}$/;
const MIN_JE_LINES = 2;
const YEAR_PAD_LEN = 4;
const DATE_PAD_LEN = 2;

/** Asserts a non-negative bigint cent value. */
export function assertNonNegCents(value: unknown, label: string): bigint {
  const c = assertCents(value, label);
  if (c < 0n) fail('INVALID_INPUT', `${label} must be non-negative`);
  return c;
}

/** Asserts a strictly positive bigint cent value. */
export function assertPosCents(value: unknown, label: string): bigint {
  const c = assertCents(value, label);
  if (c <= 0n) fail('INVALID_INPUT', `${label} must be positive`);
  return c;
}

/** Parses bigint, safe integer number, or integer cent string strictly (FM-023, FM-029). */
export function parseCentsInput(value: unknown, label: string): bigint {
  if (typeof value === 'bigint') return assertCents(value, label);
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || !Number.isSafeInteger(value)) {
      fail('INVALID_INPUT', `${label} must be a finite integer number of cents`);
    }
    return assertCents(BigInt(value), label);
  }
  if (typeof value === 'string' && INT_STR_RE.test(value.trim())) {
    return assertCents(BigInt(value.trim()), label);
  }
  fail('INVALID_INPUT', `${label} must be an integer cent value`);
}

/** Asserts a finite integer within [min, max] (FM-029). */
export function assertFiniteInt(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
    fail('INVALID_INPUT', `${label} must be a finite integer`);
  }
  if (value < min || value > max) {
    fail('INVALID_INPUT', `${label} must be between ${min} and ${max}`);
  }
  return value;
}

/** Asserts an ISO YYYY-MM-DD date string. */
export function assertIsoDate(value: unknown, label: string): string {
  if (typeof value !== 'string' || !ISO_DATE_RE.test(value)) {
    fail('INVALID_INPUT', `${label} must be YYYY-MM-DD`);
  }
  return value;
}

/** Asserts a non-empty string. */
export function assertNonEmptyStr(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    fail('INVALID_INPUT', `${label} must be a non-empty string`);
  }
  return value.trim();
}

/** Adds whole months to an ISO YYYY-MM-DD date string deterministically (UTC, clamped day). */
export function addMonthsIso(isoDate: string, monthsToAdd: number): string {
  assertIsoDate(isoDate, 'startDate');
  const parts = isoDate.split('-');
  const y = Number(parts[0]);
  const m = Number(parts[1]) - 1;
  const d = Number(parts[2]);
  const target = new Date(Date.UTC(y, m + monthsToAdd, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  const clamped = Math.min(d, lastDay);
  const yy = String(target.getUTCFullYear()).padStart(YEAR_PAD_LEN, '0');
  const mm = String(target.getUTCMonth() + 1).padStart(DATE_PAD_LEN, '0');
  const dd = String(clamped).padStart(DATE_PAD_LEN, '0');
  return `${yy}-${mm}-${dd}`;
}

/** Validates and constructs a strictly balanced JE proposal (sum of signed cents === 0n). */
export function buildBalancedJe(
  memo: string,
  entryDate: string,
  lines: readonly ScheduleJeLine[],
): ScheduleJeProposal {
  const cleanMemo = assertNonEmptyStr(memo, 'memo');
  const cleanDate = assertIsoDate(entryDate, 'entryDate');
  const nonZero = lines.filter((l) => l.amountCents !== 0n);
  if (nonZero.length < MIN_JE_LINES) {
    fail('UNBALANCED', 'JE proposal requires at least two non-zero lines');
  }
  let sum = 0n;
  for (const line of nonZero) {
    assertNonEmptyStr(line.account, 'line.account');
    assertCents(line.amountCents, 'line.amountCents');
    sum += line.amountCents;
  }
  if (sum !== 0n) {
    fail('UNBALANCED', `JE proposal "${cleanMemo}" is out of balance by ${sum.toString()} cents`);
  }
  return { memo: cleanMemo, entryDate: cleanDate, lines: nonZero, balanced: true };
}
