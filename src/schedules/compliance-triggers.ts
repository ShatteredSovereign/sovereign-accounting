/**
 * Sales-Tax Economic Nexus Tracker & Form 8275 Uncertain-Position Disclosure Triggers.
 * Uses ReadonlyMap (FM-026) — never plain-object indexing with untrusted state codes.
 */
import type {
  Form8275EvaluationRow,
  NexusEvaluationRow,
  NexusThreshold,
  StateSalesInput,
  TaxPositionInput,
} from './types.ts';
import { assertFiniteInt, assertNonEmptyStr, assertNonNegCents } from './validate.ts';

const WARN_BPS = 8_000;
const BREACH_BPS = 10_000;
const BPS_SCALE = 10_000n;
const MAX_TXN_COUNT = 100_000_000;

const DEFAULT_THRESHOLD: NexusThreshold = {
  state: 'DEFAULT',
  revenueThresholdCents: 10_000_000n,
  transactionThreshold: 200,
  rule: 'or',
};

/** Built-in baseline US economic nexus thresholds (cents). */
export const DEFAULT_NEXUS_THRESHOLDS: ReadonlyMap<string, NexusThreshold> = new Map<string, NexusThreshold>([
  ['CA', { state: 'CA', revenueThresholdCents: 50_000_000n, transactionThreshold: null, rule: 'or' }],
  ['TX', { state: 'TX', revenueThresholdCents: 50_000_000n, transactionThreshold: null, rule: 'or' }],
  ['NY', { state: 'NY', revenueThresholdCents: 50_000_000n, transactionThreshold: 100, rule: 'and' }],
  ['FL', { state: 'FL', revenueThresholdCents: 10_000_000n, transactionThreshold: null, rule: 'or' }],
  ['LA', { state: 'LA', revenueThresholdCents: 10_000_000n, transactionThreshold: null, rule: 'or' }],
  ['IL', { state: 'IL', revenueThresholdCents: 10_000_000n, transactionThreshold: 200, rule: 'or' }],
]);

function ratioBps(numerator: bigint, denominator: bigint): number {
  if (denominator <= 0n) return 0;
  return Number((numerator * BPS_SCALE) / denominator);
}

function meetsThreshold(revBps: number, txnBps: number | null, rule: 'or' | 'and', targetBps: number): boolean {
  const revHit = revBps >= targetBps;
  if (txnBps === null) return revHit;
  const txnHit = txnBps >= targetBps;
  return rule === 'and' ? (revHit && txnHit) : (revHit || txnHit);
}

function classifyNexusStatus(revBps: number, txnBps: number | null, rule: 'or' | 'and'): 'ok' | 'warning' | 'breached' {
  if (meetsThreshold(revBps, txnBps, rule, BREACH_BPS)) return 'breached';
  return meetsThreshold(revBps, txnBps, rule, WARN_BPS) ? 'warning' : 'ok';
}

/** Evaluates economic sales-tax nexus across states (warning at 80%, breach at 100%). */
export function evaluateSalesTaxNexus(
  sales: readonly StateSalesInput[],
  customThresholds?: ReadonlyMap<string, NexusThreshold>,
): readonly NexusEvaluationRow[] {
  const out: NexusEvaluationRow[] = [];
  for (const row of sales) {
    const state = assertNonEmptyStr(row.state, 'state').toUpperCase();
    const rev = assertNonNegCents(row.revenueCents, 'revenueCents');
    const txns = assertFiniteInt(row.transactionCount, 'transactionCount', 0, MAX_TXN_COUNT);
    const rule = customThresholds?.get(state) ?? DEFAULT_NEXUS_THRESHOLDS.get(state) ?? DEFAULT_THRESHOLD;
    const revBps = ratioBps(rev, rule.revenueThresholdCents);
    const txnBps = rule.transactionThreshold !== null
      ? ratioBps(BigInt(txns), BigInt(rule.transactionThreshold))
      : null;
    out.push({
      state,
      revenueCents: rev,
      revenueThresholdCents: rule.revenueThresholdCents,
      revenuePctBps: revBps,
      transactionCount: txns,
      transactionThreshold: rule.transactionThreshold,
      transactionPctBps: txnBps,
      status: classifyNexusStatus(revBps, txnBps, rule.rule),
    });
  }
  return out;
}

function evaluateOneForm8275Position(p: TaxPositionInput): Form8275EvaluationRow {
  const id = assertNonEmptyStr(p.id, 'position.id');
  const description = assertNonEmptyStr(p.description, 'position.description');
  const impact = assertNonNegCents(p.taxImpactCents, 'position.taxImpactCents');
  const reasons: string[] = [];
  const disallowed = p.authorityLevel === 'below-reasonable-basis';
  let requiresForm8275 = p.authorityLevel === 'reasonable-basis';

  if (disallowed) reasons.push('Below reasonable-basis threshold (IRC §6662/§6694): cannot be taken without higher authority');
  if (requiresForm8275) reasons.push('Reasonable-basis position (below substantial authority): Form 8275 disclosure required');
  if (p.contraryToRegulation === true) {
    requiresForm8275 = true;
    reasons.push('Position contrary to Treasury regulation: Form 8275-R disclosure required');
  }
  if (p.novelPosition === true) {
    requiresForm8275 = true;
    reasons.push('Novel / untested tax position flagged for Form 8275 disclosure review');
  }
  return {
    id, description, taxImpactCents: impact, authorityLevel: p.authorityLevel,
    requiresForm8275, disallowedWithoutHigherAuthority: disallowed,
    cpaReviewRequired: requiresForm8275 || disallowed, reasons,
  };
}

/** Evaluates uncertain tax positions for Form 8275 / 8275-R disclosure triggers. */
export function evaluateForm8275Triggers(positions: readonly TaxPositionInput[]): readonly Form8275EvaluationRow[] {
  return positions.map(evaluateOneForm8275Position);
}
