/**
 * Form 1099-DIV for S-corporation distributions paid out of C-corporation
 * accumulated earnings and profits (AE&P) after the AAA is exhausted.
 * Amounts are bigint cents. The 1099-DIV reporting threshold is $10.00.
 */
import { fail } from './errors.ts';
import { assertCents } from './money.ts';

const MIN_TAX_YEAR = 1900;
const MAX_TAX_YEAR = 2200;

/** Form 1099-DIV filing threshold: $10.00. */
export const FORM_1099_DIV_THRESHOLD_CENTS = 1_000n;

/** One shareholder distribution tested against AAA and AE&P. */
export interface Form1099DivAepInput {
  readonly taxYear: number;
  readonly distributionCents: bigint;
  readonly aaaBalanceCents: bigint;
  readonly accumulatedEpCents: bigint;
  /** Optional qualified-dividend portion of the AE&P distribution (Box 1b). */
  readonly qualifiedDividendsCents?: bigint;
}

/** 1099-DIV Box 1a / 1b result for an S-Corp AE&P distribution. */
export interface Form1099DivAepResult {
  readonly taxYear: number;
  readonly form: '1099-DIV';
  readonly thresholdCents: bigint;
  readonly distributionCents: bigint;
  readonly aaaDistributionCents: bigint;
  readonly aepDividendCents: bigint;
  readonly box1aCents: bigint;
  readonly box1bCents: bigint;
  readonly reportable: boolean;
}

function assertTaxYear(taxYear: number): number {
  if (!Number.isInteger(taxYear) || taxYear < MIN_TAX_YEAR || taxYear > MAX_TAX_YEAR) {
    fail('INVALID_INPUT', `taxYear must be an integer between ${String(MIN_TAX_YEAR)} and ${String(MAX_TAX_YEAR)}`);
  }
  return taxYear;
}

function requireNonNegativeCents(value: bigint, label: string): bigint {
  assertCents(value, label);
  if (value < 0n) fail('INVALID_INPUT', `${label} must be non-negative`);
  return value;
}

function minCents(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}

/**
 * Splits an S-Corp distribution into AAA (not 1099-DIV) and AE&P (1099-DIV).
 * Box 1a is the AE&P dividend; Box 1b is the qualified portion of that dividend.
 */
export function evaluate1099DivAep(input: Form1099DivAepInput): Form1099DivAepResult {
  const taxYear = assertTaxYear(input.taxYear);
  const distributionCents = requireNonNegativeCents(input.distributionCents, 'distributionCents');
  const aaaBalanceCents = requireNonNegativeCents(input.aaaBalanceCents, 'aaaBalanceCents');
  const accumulatedEpCents = requireNonNegativeCents(input.accumulatedEpCents, 'accumulatedEpCents');
  const qualified = requireNonNegativeCents(input.qualifiedDividendsCents ?? 0n, 'qualifiedDividendsCents');
  const aaaDistributionCents = minCents(distributionCents, aaaBalanceCents);
  const remaining = distributionCents - aaaDistributionCents;
  const aepDividendCents = minCents(remaining, accumulatedEpCents);
  const box1aCents = aepDividendCents;
  const box1bCents = minCents(qualified, box1aCents);
  return {
    taxYear,
    form: '1099-DIV',
    thresholdCents: FORM_1099_DIV_THRESHOLD_CENTS,
    distributionCents,
    aaaDistributionCents,
    aepDividendCents,
    box1aCents,
    box1bCents,
    reportable: box1aCents >= FORM_1099_DIV_THRESHOLD_CENTS,
  };
}
