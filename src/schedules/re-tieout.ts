/**
 * Retained Earnings Prior-Return Tie-Out workpaper and JE generator.
 */
import { assertCents } from '../core/money.ts';
import type { ReTieOutInput, ReTieOutResult, ScheduleJeProposal } from './types.ts';
import { assertFiniteInt, assertIsoDate, buildBalancedJe } from './validate.ts';

const DEFAULT_RE_ACCT = '3200';
const DEFAULT_SUSPENSE_ACCT = '3290';
const MIN_TAX_YEAR = 1900;
const MAX_TAX_YEAR = 2200;

function buildTieOutAdjustment(input: ReTieOutInput, priorYear: number, currentYear: number, discrepancy: bigint): ScheduleJeProposal {
  const entryDate = assertIsoDate(input.entryDate ?? `${currentYear}-12-31`, 'entryDate');
  return buildBalancedJe(`RE prior-return tie-out adjustment (${priorYear} -> ${currentYear})`, entryDate, [
    { account: input.reAccount ?? DEFAULT_RE_ACCT, amountCents: -discrepancy, memo: 'Align book RE to prior-return rollforward' },
    { account: input.suspenseAccount ?? DEFAULT_SUSPENSE_ACCT, amountCents: discrepancy, memo: 'CPA review: prior-period RE tie-out variance' },
  ]);
}

/** Verifies priorEndingRe + netIncome - distributions + priorPeriodAdj === currentEndingRe. */
export function computeRetainedEarningsTieOut(input: ReTieOutInput): ReTieOutResult {
  const priorYear = assertFiniteInt(input.priorReturnYear, 'priorReturnYear', MIN_TAX_YEAR, MAX_TAX_YEAR);
  const currentYear = assertFiniteInt(input.currentYear, 'currentYear', MIN_TAX_YEAR, MAX_TAX_YEAR);
  const priorRe = assertCents(input.priorEndingReCents, 'priorEndingReCents');
  const netIncome = assertCents(input.netIncomeCents, 'netIncomeCents');
  const distributions = assertCents(input.distributionsCents, 'distributionsCents');
  const priorAdj = assertCents(input.priorPeriodAdjCents ?? 0n, 'priorPeriodAdjCents');
  const currentRe = assertCents(input.currentEndingReCents, 'currentEndingReCents');
  const expected = priorRe + netIncome - distributions + priorAdj;
  const discrepancy = currentRe - expected;
  const tiedOut = discrepancy === 0n;
  const workpaperLines = [
    { label: `Prior Return Ending Retained Earnings (${priorYear})`, amountCents: priorRe },
    { label: `Current Year Net Income (${currentYear})`, amountCents: netIncome },
    { label: 'Less: Owner Distributions / Dividends', amountCents: -distributions },
    { label: 'Prior-Period Adjustments', amountCents: priorAdj },
    { label: `Expected Ending Retained Earnings (${currentYear})`, amountCents: expected },
    { label: `Book Ending Retained Earnings (${currentYear})`, amountCents: currentRe },
    { label: 'Discrepancy (Book - Expected)', amountCents: discrepancy },
  ];
  return {
    priorReturnYear: priorYear,
    currentYear,
    expectedEndingReCents: expected,
    currentEndingReCents: currentRe,
    discrepancyCents: discrepancy,
    tiedOut,
    workpaperLines,
    adjustmentProposal: tiedOut ? null : buildTieOutAdjustment(input, priorYear, currentYear, discrepancy),
  };
}
