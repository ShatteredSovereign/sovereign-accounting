/**
 * FP&A Policy-Modeling & Loan-Covenant Simulator (ADR 0011).
 * Evaluates capitalization / accounting elections and computes DSCR, Leverage, Current Ratio,
 * and Minimum Net Worth covenant headroom/breach flags in exact integer basis points & cents.
 */
import type { Books } from '../core/books.ts';
import { fail } from '../core/errors.ts';
import type { BalanceSheet, StatementLine } from '../core/financial-statements.ts';
import { createCustomLens, projectLens } from './engine.ts';
import type {
  CovenantMetricResult,
  CovenantThresholds,
  FpaScenarioInput,
  FpaScenarioResult,
} from './types.ts';
import {
  assertElectionKind,
  assertNonEmptyText,
  assertNonNegativeCents,
  validateCovenantThresholds,
  validateLensAdjustment,
} from './validate.ts';

const BPS_SCALE = 10_000n;
const CURRENT_ASSET_PREFIX = '1';
const CURRENT_LIABILITY_PREFIX = '2';

function isCurrentAccount(line: StatementLine, prefix: string): boolean {
  const lower = line.name.toLowerCase();
  if (lower.includes('long-term') || lower.includes('fixed') || lower.includes('accumulated') || lower.includes('equipment')) {
    return false;
  }
  return line.account.startsWith(prefix);
}

function sumCurrentLines(lines: readonly StatementLine[], prefix: string): bigint {
  let total = 0n;
  for (const line of lines) {
    if (isCurrentAccount(line, prefix)) total += line.amountCents;
  }
  return total;
}

function ratioBps(numerator: bigint, denominator: bigint): number | null {
  if (denominator <= 0n) return null;
  const scaled = (numerator * BPS_SCALE) / denominator;
  const num = Number(scaled);
  return Number.isSafeInteger(num) ? num : null;
}

function evalMinRatio(
  metric: 'dscr' | 'current_ratio',
  actualBps: number | null,
  thresholdBps: number | undefined,
): CovenantMetricResult {
  if (thresholdBps === undefined) {
    return { metric, actualBps, thresholdBps: null, headroomBps: null, status: 'not_applicable' };
  }
  if (actualBps === null) {
    return { metric, actualBps: null, thresholdBps, headroomBps: null, status: 'breach' };
  }
  const headroomBps = actualBps - thresholdBps;
  return { metric, actualBps, thresholdBps, headroomBps, status: actualBps >= thresholdBps ? 'pass' : 'breach' };
}

function evalMaxLeverage(actualBps: number | null, thresholdBps: number | undefined): CovenantMetricResult {
  if (thresholdBps === undefined) {
    return { metric: 'leverage', actualBps, thresholdBps: null, headroomBps: null, status: 'not_applicable' };
  }
  if (actualBps === null || actualBps < 0) {
    return { metric: 'leverage', actualBps, thresholdBps, headroomBps: null, status: 'breach' };
  }
  const headroomBps = thresholdBps - actualBps;
  return { metric: 'leverage', actualBps, thresholdBps, headroomBps, status: actualBps <= thresholdBps ? 'pass' : 'breach' };
}

function evalMinNetWorth(netWorthCents: bigint, minNetWorthCents: bigint | undefined): CovenantMetricResult {
  if (minNetWorthCents === undefined) {
    return { metric: 'min_net_worth', actualBps: null, thresholdBps: null, status: 'not_applicable' };
  }
  const headroomCents = netWorthCents - minNetWorthCents;
  return {
    metric: 'min_net_worth',
    actualBps: null,
    thresholdBps: null,
    actualCents: netWorthCents,
    thresholdCents: minNetWorthCents,
    headroomCents,
    status: netWorthCents >= minNetWorthCents ? 'pass' : 'breach',
  };
}

function computeNetWorth(bs: BalanceSheet): bigint {
  return bs.totalEquityCents + bs.currentNetIncomeCents;
}

function evaluateCovenants(
  metricsInput: {
    readonly dscrBps: number | null;
    readonly leverageBps: number | null;
    readonly currentRatioBps: number | null;
    readonly netWorthCents: bigint;
  },
  covenants: CovenantThresholds,
): readonly CovenantMetricResult[] {
  return [
    evalMinRatio('dscr', metricsInput.dscrBps, covenants.minDscrBps),
    evalMaxLeverage(metricsInput.leverageBps, covenants.maxLeverageBps),
    evalMinRatio('current_ratio', metricsInput.currentRatioBps, covenants.minCurrentRatioBps),
    evalMinNetWorth(metricsInput.netWorthCents, covenants.minNetWorthCents),
  ];
}

/** Evaluates a single FP&A policy scenario and its loan covenant headroom/breach flags. */
export function simulateFpaScenario(
  books: Books,
  scenario: FpaScenarioInput,
  asOf: string | null = null,
): FpaScenarioResult {
  const scenarioId = assertNonEmptyText(scenario.id, 'scenario.id');
  const name = assertNonEmptyText(scenario.name, 'scenario.name');
  const electionKind = assertElectionKind(scenario.electionKind);
  const annualDebtServiceCents = assertNonNegativeCents(scenario.annualDebtServiceCents, 'annualDebtServiceCents');
  const totalDebtCents = assertNonNegativeCents(scenario.totalDebtCents, 'totalDebtCents');
  const addbacks = assertNonNegativeCents(scenario.ebitdaAddbacksCents ?? 0n, 'ebitdaAddbacksCents');
  const covenants = validateCovenantThresholds(scenario.covenants);

  const lensId = `fpa-${scenarioId.toLowerCase().replace(/[^a-z0-9_-]/g, '-')}`.slice(0, 60);
  const lens = createCustomLens({ id: lensId, name: `FP&A: ${name}`, rules: [electionKind] });
  const adjustments = scenario.adjustments.map((adj, idx) =>
    validateLensAdjustment({ ...adj, lensId }, `${scenarioId}-adj-${idx + 1}`),
  );
  const projection = projectLens(books, lens, adjustments, asOf);

  const netIncomeCents = projection.incomeStatement.netIncomeCents;
  const ebitdaCents = netIncomeCents + addbacks;
  const netWorthCents = computeNetWorth(projection.balanceSheet);
  const currentAssetsCents = sumCurrentLines(projection.balanceSheet.assets, CURRENT_ASSET_PREFIX);
  const currentLiabilitiesCents = sumCurrentLines(projection.balanceSheet.liabilities, CURRENT_LIABILITY_PREFIX);

  const dscrBps = ratioBps(ebitdaCents, annualDebtServiceCents);
  const leverageBps = ratioBps(totalDebtCents, ebitdaCents);
  const currentRatioBps = ratioBps(currentAssetsCents, currentLiabilitiesCents);
  const metrics = evaluateCovenants({ dscrBps, leverageBps, currentRatioBps, netWorthCents }, covenants);

  return {
    scenarioId,
    name,
    electionKind,
    netIncomeCents,
    ebitdaCents,
    netWorthCents,
    currentAssetsCents,
    currentLiabilitiesCents,
    dscrBps,
    leverageBps,
    currentRatioBps,
    metrics,
    anyBreach: metrics.some((m) => m.status === 'breach'),
    projection,
  };
}

/** Evaluates multiple FP&A scenarios side-by-side over the same canonical Books ledger. */
export function simulateFpaScenarios(
  books: Books,
  scenarios: readonly FpaScenarioInput[],
  asOf: string | null = null,
): FpaScenarioResult[] {
  if (scenarios.length === 0) fail('INVALID_INPUT', 'At least one FP&A scenario is required');
  return scenarios.map((s) => simulateFpaScenario(books, s, asOf));
}
