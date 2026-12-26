/**
 * Public types for Assurance Engagement Profiles (AR-C 80, AR-C 90, AU-C),
 * Proposed vs. Unadopted Journal Entries, and AU-C 450 Summary of Uncorrected Misstatements (SUM).
 */

/** Supported assurance engagement profile kinds. */
export const ASSURANCE_PROFILE_KINDS = ['compilation', 'review', 'audit'] as const;

/** Assurance engagement profile kind. */
export type AssuranceProfileKind = (typeof ASSURANCE_PROFILE_KINDS)[number];

/** Authoritative AICPA standard code for an engagement profile. */
export type AssuranceStandardCode = 'AR-C 80' | 'AR-C 90' | 'AU-C';

/** Materiality thresholds in exact bigint cents (FM-023, FM-029). */
export interface MaterialityThresholds {
  readonly overallMaterialityCents: bigint;
  readonly performanceMaterialityCents: bigint;
  readonly trivialThresholdCents: bigint;
}

/** One required or optional engagement procedure in an assurance profile checklist. */
export interface AssuranceProcedureItem {
  readonly id: string;
  readonly standardRef: string;
  readonly title: string;
  readonly required: boolean;
  readonly status: 'open' | 'completed' | 'na';
  readonly completedBy?: string;
  readonly completedAt?: string;
  readonly notes?: string;
}

/** Status of an engagement, independence, or management representation letter. */
export interface AssuranceLetterStatus {
  readonly kind: 'engagement' | 'independence' | 'representation';
  readonly required: boolean;
  readonly status: 'pending' | 'signed';
  readonly signedBy?: string;
  readonly signedAt?: string;
}

/** Human sign-off gates for an assurance engagement. */
export interface AssuranceSignoffGates {
  readonly preparerSignedBy?: string;
  readonly reviewerSignedBy?: string;
  readonly partnerSignedBy?: string;
}

/** Stored assurance engagement profile for one client and engagement year. */
export interface AssuranceEngagementProfile {
  readonly clientId: string;
  readonly engagementYear: number;
  readonly kind: AssuranceProfileKind;
  readonly standardCode: AssuranceStandardCode;
  readonly materiality: MaterialityThresholds;
  readonly procedures: readonly AssuranceProcedureItem[];
  readonly letters: readonly AssuranceLetterStatus[];
  readonly signoffGates: AssuranceSignoffGates;
  readonly updatedAt: string;
}

/** AU-C 450 misstatement classification. */
export const MISSTATEMENT_KINDS = ['factual', 'judgmental', 'projected'] as const;

/** AU-C 450 misstatement classification. */
export type MisstatementKind = (typeof MISSTATEMENT_KINDS)[number];

/** Lifecycle status of a CPA-proposed adjusting journal entry. */
export type ProposedJeStatus = 'proposed' | 'accepted_posted' | 'passed_unadopted';

/** One balanced line of a CPA-proposed adjusting journal entry (debit positive, credit negative). */
export interface ProposedJeLine {
  readonly account: string;
  readonly amountCents: bigint;
  readonly memo?: string;
}

/** Input to create a CPA-proposed adjusting journal entry. */
export interface ProposedJeInput {
  readonly id?: string;
  readonly engagementYear: number;
  readonly date: string;
  readonly memo: string;
  readonly rationale: string;
  readonly misstatementKind: MisstatementKind;
  readonly priorPeriodCarryoverCents?: bigint;
  readonly lines: readonly ProposedJeLine[];
  readonly proposedBy: string;
}

/** Persisted CPA-proposed adjusting journal entry record. */
export interface ProposedJeRecord {
  readonly id: string;
  readonly engagementYear: number;
  readonly date: string;
  readonly memo: string;
  readonly rationale: string;
  readonly misstatementKind: MisstatementKind;
  readonly priorPeriodCarryoverCents: bigint;
  readonly lines: readonly ProposedJeLine[];
  readonly status: ProposedJeStatus;
  readonly proposedBy: string;
  readonly proposedAt: string;
  readonly decidedBy?: string;
  readonly decidedAt?: string;
  readonly decisionNote?: string;
  readonly postedProposalId?: number;
  readonly postedEntryNumber?: number;
}

/** One passed/unadopted entry evaluated inside the AU-C 450 SUM schedule. */
export interface SumItem {
  readonly proposedJeId: string;
  readonly memo: string;
  readonly misstatementKind: MisstatementKind;
  readonly incomeEffectCents: bigint;
  readonly priorPeriodEffectCents: bigint;
  readonly rolloverIncomeEffectCents: bigint;
  readonly ironCurtainIncomeEffectCents: bigint;
  readonly assetsEffectCents: bigint;
  readonly liabilitiesEffectCents: bigint;
  readonly equityEffectCents: bigint;
  readonly includedAboveTrivial: boolean;
}

/** Full AU-C 450 Summary of Uncorrected Misstatements dual-method evaluation. */
export interface SumEvaluation {
  readonly engagementYear: number;
  readonly overallMaterialityCents: bigint;
  readonly performanceMaterialityCents: bigint;
  readonly trivialThresholdCents: bigint;
  readonly items: readonly SumItem[];
  readonly omittedTrivialCount: number;
  readonly rolloverTotalIncomeCents: bigint;
  readonly ironCurtainTotalIncomeCents: bigint;
  readonly totalAssetsEffectCents: bigint;
  readonly totalLiabilitiesEffectCents: bigint;
  readonly totalEquityEffectCents: bigint;
  readonly rolloverBreachesOverall: boolean;
  readonly ironCurtainBreachesOverall: boolean;
  readonly breachesPerformance: boolean;
  readonly conclusion: 'pass' | 'material_breach';
  readonly summary: string;
}
