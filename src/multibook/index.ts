/**
 * Public entrypoint for `sovereign-accounting/multibook` (ADR 0011 Multi-Book Policy Lenses & FP&A).
 */
export {
  BUILT_IN_LENSES,
  computeLensComparison,
  createCustomLens,
  projectLens,
  recordLensDecisionToKg,
  resolvePolicyLenses,
} from './engine.ts';
export { simulateFpaScenario, simulateFpaScenarios } from './fpa-covenant.ts';
export { MultiBookStore, multiBookStorePath } from './store.ts';
export {
  BUILT_IN_LENS_IDS,
  FPA_ELECTION_KINDS,
  LENS_ADJUSTMENT_KINDS,
  type CovenantMetricResult,
  type CovenantThresholds,
  type FpaElectionKind,
  type FpaScenarioInput,
  type FpaScenarioResult,
  type LensAdjustment,
  type LensAdjustmentInput,
  type LensAdjustmentKind,
  type LensComparison,
  type LensDeltaRow,
  type LensDeltaSummary,
  type LensId,
  type LensKind,
  type LensProjection,
  type PolicyLens,
} from './types.ts';
export {
  assertAdjustmentKind,
  assertElectionKind,
  assertLensId,
  assertNonNegativeCents,
  assertPositiveBps,
  assertPositiveCents,
  parseStrictCents,
  validateCovenantThresholds,
  validateLensAdjustment,
} from './validate.ts';
