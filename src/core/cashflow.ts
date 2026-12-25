/**
 * Pure Statement of Cash Flows (Direct method: Operating, Investing, Financing) and
 * deterministic Accrual-to-Cash-Basis toggle in exact bigint cents (FM-018, FM-023).
 */
import { assertCents } from './money.ts';

/** Cash flow activity classification. */
export type CashFlowSection = 'operating' | 'investing' | 'financing';

/** One cash movement line (positive = cash inflow, negative = cash outflow). */
export interface CashFlowLine {
  readonly description: string;
  readonly section: CashFlowSection;
  readonly amountCents: bigint;
}

/** Direct-method Statement of Cash Flows with exact opening-to-ending cash tie-out. */
export interface StatementOfCashFlows {
  readonly periodLabel: string;
  readonly openingCashCents: bigint;
  readonly operatingCents: bigint;
  readonly investingCents: bigint;
  readonly financingCents: bigint;
  readonly netCashChangeCents: bigint;
  readonly endingCashCents: bigint;
}

/** Inputs required to convert accrual net income to exact cash-basis net income. */
export interface CashBasisConversionInput {
  readonly accrualRevenueCents: bigint;
  readonly accrualExpenseCents: bigint;
  readonly changeInArCents: bigint;
  readonly changeInDeferredRevenueCents: bigint;
  readonly changeInApCents: bigint;
  readonly changeInAccruedExpensesCents: bigint;
}

/** Deterministic cash-basis income statement summary. */
export interface CashBasisSummary {
  readonly cashRevenueCents: bigint;
  readonly cashExpenseCents: bigint;
  readonly cashNetIncomeCents: bigint;
  readonly accrualNetIncomeCents: bigint;
  readonly totalTimingDeltaCents: bigint;
}

/** Build a Direct-method Statement of Cash Flows with exact bigint-cent conservation. */
export function buildStatementOfCashFlows(
  periodLabel: string,
  openingCashCents: bigint,
  lines: readonly CashFlowLine[],
): StatementOfCashFlows {
  assertCents(openingCashCents, 'openingCashCents');
  let operatingCents = 0n;
  let investingCents = 0n;
  let financingCents = 0n;
  for (const line of lines) {
    assertCents(line.amountCents, line.description);
    if (line.section === 'operating') operatingCents += line.amountCents;
    else if (line.section === 'investing') investingCents += line.amountCents;
    else financingCents += line.amountCents;
  }
  const netCashChangeCents = operatingCents + investingCents + financingCents;
  return {
    periodLabel,
    openingCashCents,
    operatingCents,
    investingCents,
    financingCents,
    netCashChangeCents,
    endingCashCents: openingCashCents + netCashChangeCents,
  };
}

/**
 * Deterministic Accrual-to-Cash-Basis toggle:
 *   cashRevenue = accrualRevenue - deltaAR + deltaDeferredRevenue
 *   cashExpense = accrualExpense - deltaAP - deltaAccruedExpenses
 */
export function convertAccrualToCashBasis(input: CashBasisConversionInput): CashBasisSummary {
  assertCents(input.accrualRevenueCents, 'accrualRevenueCents');
  assertCents(input.accrualExpenseCents, 'accrualExpenseCents');
  assertCents(input.changeInArCents, 'changeInArCents');
  assertCents(input.changeInDeferredRevenueCents, 'changeInDeferredRevenueCents');
  assertCents(input.changeInApCents, 'changeInApCents');
  assertCents(input.changeInAccruedExpensesCents, 'changeInAccruedExpensesCents');

  const cashRevenueCents =
    input.accrualRevenueCents - input.changeInArCents + input.changeInDeferredRevenueCents;
  const cashExpenseCents =
    input.accrualExpenseCents - input.changeInApCents - input.changeInAccruedExpensesCents;
  const cashNetIncomeCents = cashRevenueCents - cashExpenseCents;
  const accrualNetIncomeCents = input.accrualRevenueCents - input.accrualExpenseCents;
  return {
    cashRevenueCents,
    cashExpenseCents,
    cashNetIncomeCents,
    accrualNetIncomeCents,
    totalTimingDeltaCents: cashNetIncomeCents - accrualNetIncomeCents,
  };
}
