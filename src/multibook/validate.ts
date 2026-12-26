/**
 * Fail-closed input validation for Multi-Book Policy Lenses and Covenant Modeling (FM-023, FM-029).
 */
import { fail } from '../core/errors.ts';
import { assertCents } from '../core/money.ts';
import { isoDate } from '../core/validate.ts';
import {
  FPA_ELECTION_KINDS,
  LENS_ADJUSTMENT_KINDS,
  type CovenantThresholds,
  type FpaElectionKind,
  type LensAdjustment,
  type LensAdjustmentInput,
  type LensAdjustmentKind,
} from './types.ts';

const LENS_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const INT_STRING_RE = /^-?[0-9]+$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_BPS = 100_000_000;

/** Validates a lens identifier slug and rejects prototype-pollution keys (FM-014, FM-026). */
export function assertLensId(raw: string, field = 'lensId'): string {
  const id = raw.trim().toLowerCase();
  if (!LENS_ID_RE.test(id) || FORBIDDEN_KEYS.has(id)) {
    fail('INVALID_INPUT', `${field} must match /^[a-z0-9][a-z0-9_-]{0,63}$/`);
  }
  return id;
}

/** Validates a non-empty trimmed string field. */
export function assertNonEmptyText(raw: string, field: string): string {
  const trimmed = raw.trim();
  if (trimmed === '') fail('INVALID_INPUT', `${field} must be non-empty`);
  return trimmed;
}

/** Strictly parses an untrusted integer-cent value (bigint, safe integer, or integer string) per FM-023. */
export function parseStrictCents(raw: unknown, field: string): bigint {
  if (typeof raw === 'bigint') {
    assertCents(raw, field);
    return raw;
  }
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw)) {
      fail('INVALID_INPUT', `${field} must be an exact integer number of cents (no floats/NaN/Infinity)`);
    }
    return BigInt(raw);
  }
  if (typeof raw === 'string' && INT_STRING_RE.test(raw.trim())) {
    const val = BigInt(raw.trim());
    assertCents(val, field);
    return val;
  }
  fail('INVALID_INPUT', `${field} must be an exact integer number of cents`);
}

/** Validates a strictly positive bigint cent amount (> 0n). */
export function assertPositiveCents(raw: bigint, field: string): bigint {
  assertCents(raw, field);
  if (raw <= 0n) fail('INVALID_INPUT', `${field} must be a positive integer number of cents`);
  return raw;
}

/** Validates a non-negative bigint cent amount (>= 0n). */
export function assertNonNegativeCents(raw: bigint, field: string): bigint {
  assertCents(raw, field);
  if (raw < 0n) fail('INVALID_INPUT', `${field} must be >= 0 cents`);
  return raw;
}

/** Validates an integer basis-point threshold (FM-029). */
export function assertPositiveBps(raw: number, field: string): number {
  if (!Number.isFinite(raw) || !Number.isInteger(raw) || raw <= 0 || raw > MAX_BPS) {
    fail('INVALID_INPUT', `${field} must be a finite positive integer in basis points`);
  }
  return raw;
}

/** Validates a LensAdjustmentKind against the fixed allowlist. */
export function assertAdjustmentKind(raw: string): LensAdjustmentKind {
  if (!(LENS_ADJUSTMENT_KINDS as readonly string[]).includes(raw)) {
    fail('INVALID_INPUT', `Invalid lens adjustment kind: ${raw}`);
  }
  return raw as LensAdjustmentKind;
}

/** Validates an FpaElectionKind against the fixed allowlist. */
export function assertElectionKind(raw: string): FpaElectionKind {
  if (!(FPA_ELECTION_KINDS as readonly string[]).includes(raw)) {
    fail('INVALID_INPUT', `Invalid FP&A election kind: ${raw}`);
  }
  return raw as FpaElectionKind;
}

/** Validates a LensAdjustmentInput and normalizes it into a LensAdjustment. */
export function validateLensAdjustment(input: LensAdjustmentInput, fallbackId: string): LensAdjustment {
  const id = input.id !== undefined ? assertNonEmptyText(input.id, 'id') : fallbackId;
  const lensId = assertLensId(input.lensId, 'lensId');
  const kind = assertAdjustmentKind(input.kind);
  const debitAccount = assertNonEmptyText(input.debitAccount, 'debitAccount');
  const creditAccount = assertNonEmptyText(input.creditAccount, 'creditAccount');
  if (debitAccount === creditAccount) {
    fail('UNBALANCED', 'debitAccount and creditAccount must be distinct accounts');
  }
  const amountCents = assertPositiveCents(input.amountCents, 'amountCents');
  const rationale = assertNonEmptyText(input.rationale, 'rationale');
  const effectiveDate = isoDate(input.effectiveDate, 'effectiveDate');
  const authorityRef = assertNonEmptyText(input.authorityRef, 'authorityRef');
  const rawDiff: string = input.taxDiffKind ?? (kind === 'book_to_tax' ? 'permanent' : 'temporary');
  if (rawDiff !== 'permanent' && rawDiff !== 'temporary') {
    fail('INVALID_INPUT', 'taxDiffKind must be permanent or temporary');
  }
  const taxDiffKind = rawDiff;
  return {
    id,
    lensId,
    kind,
    debitAccount,
    creditAccount,
    amountCents,
    rationale,
    effectiveDate,
    authorityRef,
    reversible: input.reversible,
    taxDiffKind,
  };
}

/** Validates all optional covenant thresholds (fail-closed on NaN/Infinity/negative). */
export function validateCovenantThresholds(covenants: CovenantThresholds): CovenantThresholds {
  if (covenants.minDscrBps !== undefined) assertPositiveBps(covenants.minDscrBps, 'minDscrBps');
  if (covenants.maxLeverageBps !== undefined) assertPositiveBps(covenants.maxLeverageBps, 'maxLeverageBps');
  if (covenants.minCurrentRatioBps !== undefined) {
    assertPositiveBps(covenants.minCurrentRatioBps, 'minCurrentRatioBps');
  }
  if (covenants.minNetWorthCents !== undefined) {
    assertCents(covenants.minNetWorthCents, 'minNetWorthCents');
  }
  return covenants;
}
