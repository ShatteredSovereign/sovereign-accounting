/**
 * Public types for Multi-Book Policy Lenses and FP&A Covenant Modeling (ADR 0011).
 * All monetary amounts are exact bigint cents (FM-023); ratios are integer basis points (10_000 = 1.00x).
 */
import type { AccountClass } from '../core/events.ts';
import type { BookToTaxBridge, BalanceSheet, IncomeStatement } from '../core/financial-statements.ts';
import type { TrialBalance } from '../core/reports.ts';

/** Built-in policy lens identifiers. */
export const BUILT_IN_LENS_IDS = ['book', 'tax', 'bank_covenant'] as const;

/** Built-in lens kind plus custom user-defined lenses. */
export type LensKind = (typeof BUILT_IN_LENS_IDS)[number] | 'custom';

/** Lens identifier (built-in or custom slug). */
export type LensId = (typeof BUILT_IN_LENS_IDS)[number] | (string & {});

/** Allowed categories for non-destructive lens adjustment entries. */
export const LENS_ADJUSTMENT_KINDS = [
  'book_to_tax',
  'capitalization',
  'depreciation',
  'accrual_to_cash',
  'covenant_addback',
  'custom',
] as const;

/** Category of a non-destructive lens adjustment entry. */
export type LensAdjustmentKind = (typeof LENS_ADJUSTMENT_KINDS)[number];

/** Named, versioned accounting policy lens layered over the canonical GL. */
export interface PolicyLens {
  readonly id: LensId;
  readonly name: string;
  readonly kind: LensKind;
  readonly version: string;
  readonly description: string;
  readonly isCustom: boolean;
  readonly rules: readonly string[];
}

/** Input required to create a non-destructive double-entry lens adjustment. */
export interface LensAdjustmentInput {
  readonly id?: string;
  readonly lensId: LensId;
  readonly kind: LensAdjustmentKind;
  readonly debitAccount: string;
  readonly creditAccount: string;
  readonly amountCents: bigint;
  readonly rationale: string;
  readonly effectiveDate: string;
  readonly authorityRef: string;
  readonly reversible: boolean;
  readonly taxDiffKind?: 'permanent' | 'temporary';
}

/** Validated, stored non-destructive lens adjustment entry. */
export interface LensAdjustment extends LensAdjustmentInput {
  readonly id: string;
  readonly taxDiffKind: 'permanent' | 'temporary';
}

/** Deterministic financial projection produced for one policy lens. */
export interface LensProjection {
  readonly lens: PolicyLens;
  readonly asOf: string | null;
  readonly trialBalance: TrialBalance;
  readonly incomeStatement: IncomeStatement;
  readonly balanceSheet: BalanceSheet;
  readonly adjustmentsApplied: readonly LensAdjustment[];
  readonly policyHash: string;
}

/** Per-account delta between the base book lens and a target policy lens. */
export interface LensDeltaRow {
  readonly account: string;
  readonly name: string;
  readonly class: AccountClass;
  readonly baseBalanceCents: bigint;
  readonly targetBalanceCents: bigint;
  readonly deltaCents: bigint;
  readonly causedByAdjustmentIds: readonly string[];
}

/** Delta summary comparing one target lens against the base book lens. */
export interface LensDeltaSummary {
  readonly targetLensId: string;
  readonly rows: readonly LensDeltaRow[];
}

/** Side-by-side multi-book comparison with exact Book-to-Tax M-1/M-3 bridge. */
export interface LensComparison {
  readonly period: string | null;
  readonly baseLensId: string;
  readonly projections: readonly LensProjection[];
  readonly deltas: readonly LensDeltaSummary[];
  readonly bookToTaxBridge: BookToTaxBridge | null;
}

/** Supported FP&A accounting-election scenarios. */
export const FPA_ELECTION_KINDS = [
  'de_minimis_safe_harbor',
  'section_179',
  'bonus_depreciation',
  'rd_capitalization',
  'accrual_to_cash',
  'custom',
] as const;

/** Accounting election modeled by an FP&A scenario. */
export type FpaElectionKind = (typeof FPA_ELECTION_KINDS)[number];

/** Loan covenant thresholds expressed in integer basis points (10_000 = 1.00x) and bigint cents. */
export interface CovenantThresholds {
  readonly minDscrBps?: number;
  readonly maxLeverageBps?: number;
  readonly minCurrentRatioBps?: number;
  readonly minNetWorthCents?: bigint;
}

/** Input definition for one FP&A policy-modeling and loan-covenant scenario. */
export interface FpaScenarioInput {
  readonly id: string;
  readonly name: string;
  readonly electionKind: FpaElectionKind;
  readonly adjustments: readonly LensAdjustmentInput[];
  readonly annualDebtServiceCents: bigint;
  readonly totalDebtCents: bigint;
  readonly ebitdaAddbacksCents?: bigint;
  readonly covenants: CovenantThresholds;
}

/** Evaluation of one loan covenant metric against its threshold. */
export interface CovenantMetricResult {
  readonly metric: 'dscr' | 'leverage' | 'current_ratio' | 'min_net_worth';
  readonly actualBps: number | null;
  readonly thresholdBps: number | null;
  readonly actualCents?: bigint;
  readonly thresholdCents?: bigint;
  readonly headroomBps?: number | null;
  readonly headroomCents?: bigint;
  readonly status: 'pass' | 'breach' | 'not_applicable';
}

/** Deterministic output of simulating one FP&A / loan-covenant scenario. */
export interface FpaScenarioResult {
  readonly scenarioId: string;
  readonly name: string;
  readonly electionKind: FpaElectionKind;
  readonly netIncomeCents: bigint;
  readonly ebitdaCents: bigint;
  readonly netWorthCents: bigint;
  readonly currentAssetsCents: bigint;
  readonly currentLiabilitiesCents: bigint;
  readonly dscrBps: number | null;
  readonly leverageBps: number | null;
  readonly currentRatioBps: number | null;
  readonly metrics: readonly CovenantMetricResult[];
  readonly anyBreach: boolean;
  readonly projection: LensProjection;
}
