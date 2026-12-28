/**
 * Two-tier rounding variance standard. Internal ledger and generated-schedule
 * math stay at a strict $0.00 tie-out. External client documents may carry a
 * configurable whole-cent rounding tolerance that is logged, never silently dropped.
 */
import { fail } from './errors.ts';
import { assertCents, formatMoney } from './money.ts';

/** Internal books and generated schedules must tie to the cent. */
export const INTERNAL_TIEOUT_TOLERANCE_CENTS = 0n;

/** Default external-document rounding tolerance: $1.00 (100 cents) per line. */
export const DEFAULT_EXTERNAL_ROUNDING_TOLERANCE_CENTS = 100n;

/** Which math standard applies to a comparison. */
export type RoundingTier = 'internal' | 'external';

/** Outcome tag for a two-tier rounding comparison. */
export type RoundingVarianceTag = 'TIED' | 'ROUNDING_VARIANCE' | 'CPA_EXCEPTION';

/** One expected-versus-actual cent comparison under the two-tier standard. */
export interface RoundingVarianceInput {
  readonly expectedCents: bigint;
  readonly actualCents: bigint;
  readonly tier: RoundingTier;
  readonly toleranceCents?: bigint;
  readonly label?: string;
}

/** Logged result of a two-tier rounding comparison. */
export interface RoundingVarianceResult {
  readonly expectedCents: bigint;
  readonly actualCents: bigint;
  readonly deltaCents: bigint;
  readonly absDeltaCents: bigint;
  readonly toleranceCents: bigint;
  readonly tag: RoundingVarianceTag;
  readonly failsTieOut: boolean;
  readonly auditNote: string;
}

function absCents(value: bigint): bigint {
  return value < 0n ? -value : value;
}

function resolveTolerance(tier: RoundingTier, toleranceCents: bigint | undefined): bigint {
  if (tier === 'internal') return INTERNAL_TIEOUT_TOLERANCE_CENTS;
  const raw = toleranceCents ?? DEFAULT_EXTERNAL_ROUNDING_TOLERANCE_CENTS;
  assertCents(raw, 'toleranceCents');
  if (raw < 0n) fail('INVALID_INPUT', 'toleranceCents must be zero or positive');
  return raw;
}

function tagFor(absDelta: bigint, tolerance: bigint): RoundingVarianceTag {
  if (absDelta === 0n) return 'TIED';
  if (absDelta <= tolerance) return 'ROUNDING_VARIANCE';
  return 'CPA_EXCEPTION';
}

function auditNoteFor(tag: RoundingVarianceTag, label: string, delta: bigint, tolerance: bigint): string {
  const money = formatMoney(delta);
  if (tag === 'TIED') return `${label} tied at $0.00.`;
  if (tag === 'ROUNDING_VARIANCE') {
    return `${label} ROUNDING_VARIANCE of ${money} is within the ${formatMoney(tolerance)} external tolerance; tie-out is not failed.`;
  }
  return `${label} CPA_EXCEPTION: exact delta ${money} exceeds the ${formatMoney(tolerance)} tolerance.`;
}

/**
 * Compare two integer-cent amounts under the internal zero-tolerance rule or the
 * external rounding-variance rule. Internal deltas always fail the tie-out.
 */
export function evaluateRoundingVariance(input: RoundingVarianceInput): RoundingVarianceResult {
  const expectedCents = assertCents(input.expectedCents, 'expectedCents');
  const actualCents = assertCents(input.actualCents, 'actualCents');
  const toleranceCents = resolveTolerance(input.tier, input.toleranceCents);
  const deltaCents = actualCents - expectedCents;
  const absDeltaCents = absCents(deltaCents);
  const tag = tagFor(absDeltaCents, toleranceCents);
  const label = (input.label ?? 'Tie-out').trim() || 'Tie-out';
  return {
    expectedCents,
    actualCents,
    deltaCents,
    absDeltaCents,
    toleranceCents,
    tag,
    failsTieOut: tag === 'CPA_EXCEPTION',
    auditNote: auditNoteFor(tag, label, deltaCents, toleranceCents),
  };
}
