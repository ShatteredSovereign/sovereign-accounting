/**
 * Deterministic bigint-cents payroll calculation engine (FM-023, FM-029).
 * Handles W-2 salary/hourly + 1.5x overtime, IRS Pub 15-T federal withholding,
 * FICA wage-base cap crossings, Additional Medicare $200k crossing, FUTA/SUTA caps, and 1099-NEC.
 */
import { fail } from '../core/errors.ts';
import { assertFiniteInt, assertNonNegCents } from '../schedules/validate.ts';
import { getPayrollTaxTable, periodsPerYear, type PayrollTaxTable, type TaxTableOverride } from './tax-tables.ts';
import type {
  PayLineCalculation,
  PayRunLineInput,
  PayrollTaxYear,
  WorkerRecord,
  WorkerYtdTotals,
} from './types.ts';

const BPS_SCALE = 10_000n;
const BPS_HALF = 5_000n;
const HOURS_SCALE = 100n;
const HOURS_HALF = 50n;
const OT_NUMERATOR = 3n;
const OT_DENOMINATOR = 200n;
const OT_HALF = 100n;
const MAX_HOURS_HUNDREDTHS = 100_000;

interface GrossParts {
  readonly regularPayCents: bigint;
  readonly overtimePayCents: bigint;
  readonly bonusCents: bigint;
  readonly reimbursementCents: bigint;
}

interface W2TaxBreakdown {
  readonly preTaxDeductionCents: bigint;
  readonly federalTaxableCents: bigint;
  readonly federalWithholdingCents: bigint;
  readonly stateWithholdingCents: bigint;
  readonly ssTaxableCents: bigint;
  readonly ssEmployeeCents: bigint;
  readonly ssEmployerCents: bigint;
  readonly medicareTaxableCents: bigint;
  readonly medicareEmployeeCents: bigint;
  readonly addlMedicareEmployeeCents: bigint;
  readonly medicareEmployerCents: bigint;
  readonly futaTaxableCents: bigint;
  readonly futaEmployerCents: bigint;
  readonly sutaTaxableCents: bigint;
  readonly sutaEmployerCents: bigint;
}

/** Empty YTD accumulator for a worker's first pay run of a tax year. */
export const ZERO_YTD: WorkerYtdTotals = {
  grossPayCents: 0n,
  taxableWagesCents: 0n,
  federalWithholdingCents: 0n,
  stateWithholdingCents: 0n,
  ssTaxableCents: 0n,
  ssEmployeeCents: 0n,
  medicareTaxableCents: 0n,
  medicareEmployeeCents: 0n,
  addlMedicareEmployeeCents: 0n,
  futaTaxableCents: 0n,
  sutaTaxableCents: 0n,
  preTaxDeductionCents: 0n,
  postTaxDeductionCents: 0n,
  netPayCents: 0n,
};

/** Exact half-up basis-point multiplication in bigint cents. */
export function mulBps(cents: bigint, bps: bigint): bigint {
  if (cents <= 0n || bps <= 0n) return 0n;
  return (cents * bps + BPS_HALF) / BPS_SCALE;
}

/** Computes taxable portion of current wages subject to an annual YTD cap (handles partial crossing). */
export function cappedTaxableWages(priorYtdWages: bigint, currentWages: bigint, annualCap: bigint): bigint {
  if (currentWages <= 0n || annualCap <= 0n || priorYtdWages >= annualCap) return 0n;
  const remaining = annualCap - priorYtdWages;
  return currentWages <= remaining ? currentWages : remaining;
}

/** Computes portion of current wages exceeding an annual YTD threshold (e.g. $200k Addl Medicare). */
export function excessOverYtdThreshold(priorYtdWages: bigint, currentWages: bigint, threshold: bigint): bigint {
  if (currentWages <= 0n) return 0n;
  if (priorYtdWages >= threshold) return currentWages;
  const newYtd = priorYtdWages + currentWages;
  return newYtd > threshold ? newYtd - threshold : 0n;
}

function computeHourlyPay(worker: WorkerRecord, input: PayRunLineInput): { regularPayCents: bigint; overtimePayCents: bigint } {
  const regH = assertFiniteInt(input.regularHoursHundredths ?? 0, 'regularHoursHundredths', 0, MAX_HOURS_HUNDREDTHS);
  const otH = assertFiniteInt(input.overtimeHoursHundredths ?? 0, 'overtimeHoursHundredths', 0, MAX_HOURS_HUNDREDTHS);
  const regularPayCents = (worker.payRateCents * BigInt(regH) + HOURS_HALF) / HOURS_SCALE;
  const overtimePayCents = (worker.payRateCents * OT_NUMERATOR * BigInt(otH) + OT_HALF) / OT_DENOMINATOR;
  return { regularPayCents, overtimePayCents };
}

function computeBasePay(worker: WorkerRecord, input: PayRunLineInput): { regularPayCents: bigint; overtimePayCents: bigint } {
  if (worker.kind === '1099' || worker.payType === 'flat') {
    const flat = input.flatAmountCents !== undefined
      ? assertNonNegCents(input.flatAmountCents, 'flatAmountCents')
      : worker.payRateCents;
    return { regularPayCents: flat, overtimePayCents: 0n };
  }
  if (worker.payType === 'salary') {
    const periods = BigInt(periodsPerYear(worker.payFrequency));
    return { regularPayCents: (worker.payRateCents + periods / 2n) / periods, overtimePayCents: 0n };
  }
  return computeHourlyPay(worker, input);
}

function computeGrossParts(worker: WorkerRecord, input: PayRunLineInput): GrossParts {
  const bonusCents = assertNonNegCents(input.bonusCents ?? 0n, 'bonusCents');
  const reimbursementCents = assertNonNegCents(input.reimbursementCents ?? 0n, 'reimbursementCents');
  const base = computeBasePay(worker, input);
  return { ...base, bonusCents, reimbursementCents };
}

function computeAnnualFederalTax(annualTaxable: bigint, worker: WorkerRecord, table: PayrollTaxTable): bigint {
  const stdDed = table.standardDeduction.get(worker.filingStatus) ?? 0n;
  if (annualTaxable <= stdDed) return 0n;
  const adjusted = annualTaxable - stdDed;
  const brackets = table.brackets.get(worker.filingStatus) ?? [];
  let chosen = brackets[0];
  for (const b of brackets) {
    if (adjusted >= b.floorCents) chosen = b;
  }
  if (chosen === undefined) return 0n;
  return chosen.baseTaxCents + mulBps(adjusted - chosen.floorCents, chosen.rateBps);
}

function computeContractorLine(worker: WorkerRecord, parts: GrossParts): PayLineCalculation {
  const grossPayCents = parts.regularPayCents + parts.overtimePayCents + parts.bonusCents + parts.reimbursementCents;
  return {
    workerId: worker.workerId,
    workerName: worker.name,
    workerKind: '1099',
    ...parts,
    grossPayCents,
    preTaxDeductionCents: 0n,
    federalTaxableCents: 0n,
    federalWithholdingCents: 0n,
    stateWithholdingCents: 0n,
    ssTaxableCents: 0n,
    ssEmployeeCents: 0n,
    ssEmployerCents: 0n,
    medicareTaxableCents: 0n,
    medicareEmployeeCents: 0n,
    addlMedicareEmployeeCents: 0n,
    medicareEmployerCents: 0n,
    futaTaxableCents: 0n,
    futaEmployerCents: 0n,
    sutaTaxableCents: 0n,
    sutaEmployerCents: 0n,
    postTaxDeductionCents: 0n,
    totalEmployeeTaxesCents: 0n,
    netPayCents: grossPayCents,
    totalEmployerTaxesCents: 0n,
    employerTotalCostCents: grossPayCents,
  };
}

function computeW2Taxes(
  worker: WorkerRecord,
  taxableGross: bigint,
  ytd: WorkerYtdTotals,
  table: PayrollTaxTable,
): W2TaxBreakdown {
  const preTaxDeductionCents = worker.preTaxDeductionCents <= taxableGross ? worker.preTaxDeductionCents : taxableGross;
  const federalTaxableCents = taxableGross - preTaxDeductionCents;
  const periods = BigInt(periodsPerYear(worker.payFrequency));
  const annualFedTax = computeAnnualFederalTax(federalTaxableCents * periods, worker, table);
  const federalWithholdingCents = (annualFedTax + periods / 2n) / periods + worker.extraWithholdingCents;
  const stateWithholdingCents = mulBps(federalTaxableCents, BigInt(worker.stateTaxRateBps));
  const ssTaxableCents = cappedTaxableWages(ytd.ssTaxableCents, taxableGross, table.ssWageBaseCents);
  const ssEmployeeCents = mulBps(ssTaxableCents, table.ssRateBps);
  const medicareEmployeeCents = mulBps(taxableGross, table.medicareRateBps);
  const addlMedWages = excessOverYtdThreshold(ytd.medicareTaxableCents, taxableGross, table.addlMedicareThresholdCents);
  const addlMedicareEmployeeCents = mulBps(addlMedWages, table.addlMedicareRateBps);
  const futaTaxableCents = cappedTaxableWages(ytd.futaTaxableCents, taxableGross, table.futaWageBaseCents);
  const sutaTaxableCents = cappedTaxableWages(ytd.sutaTaxableCents, taxableGross, worker.sutaWageBaseCents);
  return {
    preTaxDeductionCents,
    federalTaxableCents,
    federalWithholdingCents,
    stateWithholdingCents,
    ssTaxableCents,
    ssEmployeeCents,
    ssEmployerCents: ssEmployeeCents,
    medicareTaxableCents: taxableGross,
    medicareEmployeeCents,
    addlMedicareEmployeeCents,
    medicareEmployerCents: medicareEmployeeCents,
    futaTaxableCents,
    futaEmployerCents: mulBps(futaTaxableCents, table.futaRateBps),
    sutaTaxableCents,
    sutaEmployerCents: mulBps(sutaTaxableCents, BigInt(worker.sutaRateBps)),
  };
}

/** Tax year and optional offline override configuration for calculatePayLine. */
export type PayLineTaxConfig = PayrollTaxYear | { readonly taxYear: PayrollTaxYear; readonly override?: TaxTableOverride };

/** Calculates one worker's pay line deterministically in bigint cents. */
export function calculatePayLine(
  worker: WorkerRecord,
  input: PayRunLineInput,
  ytd: WorkerYtdTotals,
  taxConfig: PayLineTaxConfig,
): PayLineCalculation {
  const parts = computeGrossParts(worker, input);
  if (worker.kind === '1099') return computeContractorLine(worker, parts);
  const table = typeof taxConfig === 'number'
    ? getPayrollTaxTable(taxConfig)
    : getPayrollTaxTable(taxConfig.taxYear, taxConfig.override);
  const grossPayCents = parts.regularPayCents + parts.overtimePayCents + parts.bonusCents + parts.reimbursementCents;
  const taxes = computeW2Taxes(worker, grossPayCents - parts.reimbursementCents, ytd, table);
  const totalEmployeeTaxesCents =
    taxes.federalWithholdingCents + taxes.stateWithholdingCents + taxes.ssEmployeeCents +
    taxes.medicareEmployeeCents + taxes.addlMedicareEmployeeCents;
  const postTaxDeductionCents = worker.postTaxDeductionCents;
  const netPayCents = grossPayCents - taxes.preTaxDeductionCents - totalEmployeeTaxesCents - postTaxDeductionCents;
  if (netPayCents < 0n) {
    fail('INVALID_INPUT', `Worker ${worker.workerId} deductions and taxes exceed gross pay (net pay would be negative)`);
  }
  const totalEmployerTaxesCents =
    taxes.ssEmployerCents + taxes.medicareEmployerCents + taxes.futaEmployerCents + taxes.sutaEmployerCents;
  return {
    workerId: worker.workerId,
    workerName: worker.name,
    workerKind: 'w2',
    ...parts,
    grossPayCents,
    ...taxes,
    postTaxDeductionCents,
    totalEmployeeTaxesCents,
    netPayCents,
    totalEmployerTaxesCents,
    employerTotalCostCents: grossPayCents + totalEmployerTaxesCents,
  };
}
