/**
 * Shared types and named thresholds for the deterministic Forensic GL Cleanup Engine.
 */
import { fail } from '../core/errors.ts';
import type { AccountClass, NormalSide } from '../core/events.ts';
import { isoDate } from '../core/validate.ts';

/** Default capitalization threshold: $2,500.00. */
export const DEFAULT_CAPITALIZATION_THRESHOLD_CENTS = 250_000n;

/** Default YoY percent threshold (25%). */
export const DEFAULT_YOY_PCT_THRESHOLD = 25n;

/** Default YoY dollar threshold: $1,000.00. */
export const DEFAULT_YOY_DOLLAR_THRESHOLD_CENTS = 100_000n;

/** Default large-suspense threshold: $1,000.00. */
export const DEFAULT_SUSPENSE_THRESHOLD_CENTS = 100_000n;

/** Single-transaction outlier multiple versus the account median. */
export const DEFAULT_OUTLIER_MULTIPLE = 3n;

/** Finding kinds emitted by the forensic scan. */
export type ForensicFindingKind =
  | 're_break'
  | 'negative_cash'
  | 'negative_ar'
  | 'negative_ap'
  | 'abnormal_sign'
  | 'expensed_capex'
  | 'misposted_loan'
  | 'misposted_disposal'
  | 'suspense_balance'
  | 'yoy_variance'
  | 'txn_outlier';

/** One deterministic forensic finding with an exact cent variance. */
export interface ForensicFinding {
  readonly id: string;
  readonly kind: ForensicFindingKind;
  readonly account: string;
  readonly accountName: string;
  readonly varianceCents: bigint;
  readonly summary: string;
  readonly deterministicAje: boolean;
}

/** Chart-of-accounts row used by forensic classifiers. */
export interface ForensicAccount {
  readonly number: string;
  readonly name: string;
  readonly class: AccountClass;
  readonly normal: NormalSide;
}

/** Configurable scan thresholds. All money fields are bigint cents. */
export interface ForensicScanOptions {
  readonly taxYear: number;
  readonly fromDate?: string;
  readonly asOfDate?: string;
  readonly capitalizationThresholdCents?: bigint;
  readonly yoyPctThreshold?: bigint;
  readonly yoyDollarThresholdCents?: bigint;
  readonly suspenseThresholdCents?: bigint;
  readonly outlierMultiple?: bigint;
}

/** Resolved scan thresholds after defaults are applied. */
export interface ResolvedForensicOptions {
  readonly taxYear: number;
  readonly priorYear: number;
  readonly fromDate?: string;
  readonly asOfDate?: string;
  readonly capitalizationThresholdCents: bigint;
  readonly yoyPctThreshold: bigint;
  readonly yoyDollarThresholdCents: bigint;
  readonly suspenseThresholdCents: bigint;
  readonly outlierMultiple: bigint;
}

/** Proposed correcting AJE that stays unposted until a human signs. */
export interface ForensicAjeProposal {
  readonly findingId: string;
  readonly date: string;
  readonly memo: string;
  readonly isAje: true;
  readonly status: 'PROPOSED';
  readonly lines: readonly { readonly account: string; readonly amountCents: bigint; readonly memo: string }[];
}

/** One PBC question ready to copy to the client. */
export interface ForensicPbcQuestion {
  readonly findingId: string;
  readonly question: string;
}

/** Absolute value of a bigint cent amount. */
export function absCents(value: bigint): bigint {
  return value < 0n ? -value : value;
}

const MIN_TAX_YEAR = 1900;
const MAX_TAX_YEAR = 2200;

function requireYear(taxYear: number): number {
  if (!Number.isInteger(taxYear) || taxYear < MIN_TAX_YEAR || taxYear > MAX_TAX_YEAR) {
    fail('INVALID_INPUT', 'taxYear must be an integer year between 1900 and 2200');
  }
  return taxYear;
}

function positiveOrDefault(value: bigint | undefined, fallback: bigint, label: string): bigint {
  const resolved = value ?? fallback;
  if (resolved <= 0n) fail('INVALID_INPUT', `${label} must be a positive cent amount`);
  return resolved;
}

function optionalYearDate(value: string | undefined, taxYear: number, label: string): string | undefined {
  if (value === undefined) return undefined;
  const date = isoDate(value, label);
  if (Number(date.slice(0, 4)) !== taxYear) fail('INVALID_INPUT', `${label} must fall in taxYear`);
  return date;
}

function resolveDateRange(
  options: ForensicScanOptions,
  taxYear: number,
): { readonly fromDate?: string; readonly asOfDate?: string } {
  const fromDate = optionalYearDate(options.fromDate, taxYear, 'fromDate');
  const asOfDate = optionalYearDate(options.asOfDate, taxYear, 'asOfDate');
  const rangeEnd = asOfDate ?? `${String(taxYear)}-12-31`;
  if (fromDate !== undefined && fromDate > rangeEnd) fail('INVALID_INPUT', 'fromDate must be on or before asOfDate');
  return {
    ...(fromDate === undefined ? {} : { fromDate }),
    ...(asOfDate === undefined ? {} : { asOfDate }),
  };
}

/** Apply documented defaults and reject non-positive thresholds. */
export function resolveForensicOptions(options: ForensicScanOptions): ResolvedForensicOptions {
  const taxYear = requireYear(options.taxYear);
  return {
    taxYear,
    priorYear: taxYear - 1,
    ...resolveDateRange(options, taxYear),
    capitalizationThresholdCents: positiveOrDefault(
      options.capitalizationThresholdCents,
      DEFAULT_CAPITALIZATION_THRESHOLD_CENTS,
      'capitalizationThresholdCents',
    ),
    yoyPctThreshold: positiveOrDefault(options.yoyPctThreshold, DEFAULT_YOY_PCT_THRESHOLD, 'yoyPctThreshold'),
    yoyDollarThresholdCents: positiveOrDefault(
      options.yoyDollarThresholdCents,
      DEFAULT_YOY_DOLLAR_THRESHOLD_CENTS,
      'yoyDollarThresholdCents',
    ),
    suspenseThresholdCents: positiveOrDefault(
      options.suspenseThresholdCents,
      DEFAULT_SUSPENSE_THRESHOLD_CENTS,
      'suspenseThresholdCents',
    ),
    outlierMultiple: positiveOrDefault(options.outlierMultiple, DEFAULT_OUTLIER_MULTIPLE, 'outlierMultiple'),
  };
}
