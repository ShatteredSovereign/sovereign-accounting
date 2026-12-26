/**
 * Internal SQLite row mappers, validation, and symlink guards for PayrollStore (FM-023, FM-031).
 */
import type { SQLOutputValue } from 'node:sqlite';
import { closeSync, constants as fsConstants, existsSync, fstatSync, lstatSync, openSync } from 'node:fs';
import { fail } from '../core/errors.ts';
import { assertFiniteInt, assertNonEmptyStr, assertNonNegCents } from '../schedules/validate.ts';
import { ZERO_YTD } from './calculator.ts';
import { DEFAULT_SUTA_RATE_BPS, DEFAULT_SUTA_WAGE_BASE_CENTS } from './tax-tables.ts';
import type {
  FilingStatus,
  PayFrequency,
  PayLineCalculation,
  PayRunRecord,
  PayrollTaxYear,
  PayType,
  WorkerInput,
  WorkerKind,
  WorkerRecord,
  WorkerYtdTotals,
} from './types.ts';

const VALID_WORKER_KINDS = new Set<string>(['w2', '1099']);
const VALID_PAY_TYPES = new Set<string>(['salary', 'hourly', 'flat']);
const VALID_FREQS = new Set<string>(['weekly', 'biweekly', 'semimonthly', 'monthly']);
const VALID_FILING = new Set<string>(['single', 'married', 'head_of_household']);
const TIN_LAST4_RE = /^[0-9]{4}$/;
const MAX_RATE_BPS = 5_000;

/** Refuses symlinked or non-regular-file store targets across POSIX & Windows (FM-031). */
export function assertPayrollStoreNotSymlink(filePath: string): void {
  if (!existsSync(filePath)) return;
  if (lstatSync(filePath).isSymbolicLink()) {
    fail('INVALID_INPUT', `Refusing to open symlinked payroll store: ${filePath}`);
  }
  const noFollow = typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0;
  const fd = openSync(filePath, fsConstants.O_RDONLY | noFollow);
  try {
    if (!fstatSync(fd).isFile()) {
      fail('INVALID_INPUT', `Payroll store path is not a regular file: ${filePath}`);
    }
  } finally {
    closeSync(fd);
  }
}

/** Serializes a PayLineCalculation with bigint cents as strings. */
export function serializePayLine(line: PayLineCalculation): string {
  return JSON.stringify(line, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));
}

/** Deserializes a persisted PayLineCalculation JSON string. */
export function deserializePayLine(rawJson: string): PayLineCalculation {
  const o = JSON.parse(rawJson) as Record<string, string>;
  const bi = (k: string): bigint => BigInt(o[k] ?? '0');
  return {
    workerId: o['workerId'] ?? '',
    workerName: o['workerName'] ?? '',
    workerKind: o['workerKind'] === '1099' ? '1099' : 'w2',
    regularPayCents: bi('regularPayCents'),
    overtimePayCents: bi('overtimePayCents'),
    bonusCents: bi('bonusCents'),
    reimbursementCents: bi('reimbursementCents'),
    grossPayCents: bi('grossPayCents'),
    preTaxDeductionCents: bi('preTaxDeductionCents'),
    federalTaxableCents: bi('federalTaxableCents'),
    federalWithholdingCents: bi('federalWithholdingCents'),
    stateWithholdingCents: bi('stateWithholdingCents'),
    ssTaxableCents: bi('ssTaxableCents'),
    ssEmployeeCents: bi('ssEmployeeCents'),
    ssEmployerCents: bi('ssEmployerCents'),
    medicareTaxableCents: bi('medicareTaxableCents'),
    medicareEmployeeCents: bi('medicareEmployeeCents'),
    addlMedicareEmployeeCents: bi('addlMedicareEmployeeCents'),
    medicareEmployerCents: bi('medicareEmployerCents'),
    futaTaxableCents: bi('futaTaxableCents'),
    futaEmployerCents: bi('futaEmployerCents'),
    sutaTaxableCents: bi('sutaTaxableCents'),
    sutaEmployerCents: bi('sutaEmployerCents'),
    postTaxDeductionCents: bi('postTaxDeductionCents'),
    totalEmployeeTaxesCents: bi('totalEmployeeTaxesCents'),
    netPayCents: bi('netPayCents'),
    totalEmployerTaxesCents: bi('totalEmployerTaxesCents'),
    employerTotalCostCents: bi('employerTotalCostCents'),
  };
}

/** SQLite row shape returned by DatabaseSync. */
export type SqlRow = Record<string, SQLOutputValue>;

/** Maps a SQLite worker row to WorkerRecord. */
export function mapWorkerRow(r: SqlRow): WorkerRecord {
  return {
    workerId: String(r['worker_id']),
    name: String(r['name']),
    kind: String(r['kind']) as WorkerKind,
    payType: String(r['pay_type']) as PayType,
    payRateCents: BigInt(String(r['pay_rate_cents'])),
    payFrequency: String(r['pay_frequency']) as PayFrequency,
    filingStatus: String(r['filing_status']) as FilingStatus,
    extraWithholdingCents: BigInt(String(r['extra_withholding_cents'])),
    stateTaxRateBps: Number(r['state_tax_rate_bps']),
    preTaxDeductionCents: BigInt(String(r['pre_tax_deduction_cents'])),
    postTaxDeductionCents: BigInt(String(r['post_tax_deduction_cents'])),
    sutaRateBps: Number(r['suta_rate_bps']),
    sutaWageBaseCents: BigInt(String(r['suta_wage_base_cents'])),
    w9OnFile: Number(r['w9_on_file']) === 1,
    tinLast4: String(r['tin_last4']),
    active: Number(r['active']) === 1,
    createdAt: String(r['created_at']),
    updatedAt: String(r['updated_at']),
  };
}

/** Maps a SQLite pay-run row to PayRunRecord. */
export function mapRunRow(r: SqlRow): PayRunRecord {
  return {
    runId: String(r['run_id']),
    idempotencyKey: String(r['idempotency_key']),
    payDate: String(r['pay_date']),
    periodStart: String(r['period_start']),
    periodEnd: String(r['period_end']),
    taxYear: Number(r['tax_year']) as PayrollTaxYear,
    totalGrossCents: BigInt(String(r['total_gross_cents'])),
    totalNetCents: BigInt(String(r['total_net_cents'])),
    totalEmployeeTaxesCents: BigInt(String(r['total_employee_taxes_cents'])),
    totalEmployerTaxesCents: BigInt(String(r['total_employer_taxes_cents'])),
    totalEmployerCostCents: BigInt(String(r['total_employer_cost_cents'])),
    ledgerEntryNumber: r['ledger_entry_number'] === null ? null : Number(r['ledger_entry_number']),
    ledgerProposalId: r['ledger_proposal_id'] === null ? null : Number(r['ledger_proposal_id']),
    createdAt: String(r['created_at']),
  };
}

function assertEnum(value: string, allowed: ReadonlySet<string>, label: string): void {
  if (!allowed.has(value)) fail('INVALID_INPUT', `Invalid ${label}: ${value}`);
}

/** Validated worker payload ready for SQLite persistence. */
export interface ValidatedWorker {
  readonly workerId: string;
  readonly name: string;
  readonly kind: WorkerKind;
  readonly payType: PayType;
  readonly payRateCents: bigint;
  readonly payFrequency: PayFrequency;
  readonly filingStatus: FilingStatus;
  readonly extraWithholdingCents: bigint;
  readonly stateTaxRateBps: number;
  readonly preTaxDeductionCents: bigint;
  readonly postTaxDeductionCents: bigint;
  readonly sutaRateBps: number;
  readonly sutaWageBaseCents: bigint;
  readonly w9OnFile: boolean;
  readonly tinLast4: string;
  readonly active: boolean;
}

function validateWorkerEnums(input: WorkerInput): { payFrequency: PayFrequency; filingStatus: FilingStatus; tinLast4: string } {
  const payFrequency = input.payFrequency ?? 'biweekly';
  const filingStatus = input.filingStatus ?? 'single';
  assertEnum(input.kind, VALID_WORKER_KINDS, 'worker kind');
  assertEnum(input.payType, VALID_PAY_TYPES, 'payType');
  assertEnum(payFrequency, VALID_FREQS, 'payFrequency');
  assertEnum(filingStatus, VALID_FILING, 'filingStatus');
  const tinLast4 = (input.tinLast4 ?? '').trim();
  if (tinLast4 !== '' && !TIN_LAST4_RE.test(tinLast4)) {
    fail('INVALID_INPUT', 'tinLast4 must be exactly 4 digits (never store full SSN/EIN)');
  }
  return { payFrequency, filingStatus, tinLast4 };
}

function validateWorkerAmounts(input: WorkerInput): {
  payRateCents: bigint; extraWithholdingCents: bigint; stateTaxRateBps: number;
  preTaxDeductionCents: bigint; postTaxDeductionCents: bigint; sutaRateBps: number; sutaWageBaseCents: bigint;
} {
  return {
    payRateCents: assertNonNegCents(input.payRateCents, 'payRateCents'),
    extraWithholdingCents: assertNonNegCents(input.extraWithholdingCents ?? 0n, 'extraWithholdingCents'),
    stateTaxRateBps: assertFiniteInt(input.stateTaxRateBps ?? 0, 'stateTaxRateBps', 0, MAX_RATE_BPS),
    preTaxDeductionCents: assertNonNegCents(input.preTaxDeductionCents ?? 0n, 'preTaxDeductionCents'),
    postTaxDeductionCents: assertNonNegCents(input.postTaxDeductionCents ?? 0n, 'postTaxDeductionCents'),
    sutaRateBps: assertFiniteInt(input.sutaRateBps ?? DEFAULT_SUTA_RATE_BPS, 'sutaRateBps', 0, MAX_RATE_BPS),
    sutaWageBaseCents: assertNonNegCents(input.sutaWageBaseCents ?? DEFAULT_SUTA_WAGE_BASE_CENTS, 'sutaWageBaseCents'),
  };
}

/** Validates WorkerInput strictly, rejecting full SSNs/EINs and out-of-range rates. */
export function validateWorkerInput(input: WorkerInput): ValidatedWorker {
  const enums = validateWorkerEnums(input);
  const amounts = validateWorkerAmounts(input);
  return {
    workerId: assertNonEmptyStr(input.workerId, 'workerId'),
    name: assertNonEmptyStr(input.name, 'name'),
    kind: input.kind,
    payType: input.payType,
    ...amounts,
    ...enums,
    w9OnFile: input.w9OnFile ?? false,
    active: input.active ?? true,
  };
}

/** Sums an array of PayLineCalculations into WorkerYtdTotals. */
export function accumulateYtd(lines: readonly PayLineCalculation[]): WorkerYtdTotals {
  let acc = ZERO_YTD;
  for (const l of lines) {
    acc = {
      grossPayCents: acc.grossPayCents + l.grossPayCents,
      taxableWagesCents: acc.taxableWagesCents + (l.grossPayCents - l.reimbursementCents),
      federalWithholdingCents: acc.federalWithholdingCents + l.federalWithholdingCents,
      stateWithholdingCents: acc.stateWithholdingCents + l.stateWithholdingCents,
      ssTaxableCents: acc.ssTaxableCents + l.ssTaxableCents,
      ssEmployeeCents: acc.ssEmployeeCents + l.ssEmployeeCents,
      medicareTaxableCents: acc.medicareTaxableCents + l.medicareTaxableCents,
      medicareEmployeeCents: acc.medicareEmployeeCents + l.medicareEmployeeCents,
      addlMedicareEmployeeCents: acc.addlMedicareEmployeeCents + l.addlMedicareEmployeeCents,
      futaTaxableCents: acc.futaTaxableCents + l.futaTaxableCents,
      sutaTaxableCents: acc.sutaTaxableCents + l.sutaTaxableCents,
      preTaxDeductionCents: acc.preTaxDeductionCents + l.preTaxDeductionCents,
      postTaxDeductionCents: acc.postTaxDeductionCents + l.postTaxDeductionCents,
      netPayCents: acc.netPayCents + l.netPayCents,
    };
  }
  return acc;
}

/** Sums run-level totals across all lines of a pay run. */
export function sumRunTotals(lines: readonly PayLineCalculation[]): {
  readonly gross: bigint;
  readonly net: bigint;
  readonly empTax: bigint;
  readonly erTax: bigint;
  readonly erCost: bigint;
} {
  let gross = 0n;
  let net = 0n;
  let empTax = 0n;
  let erTax = 0n;
  let erCost = 0n;
  for (const l of lines) {
    gross += l.grossPayCents;
    net += l.netPayCents;
    empTax += l.totalEmployeeTaxesCents;
    erTax += l.totalEmployerTaxesCents;
    erCost += l.employerTotalCostCents;
  }
  return { gross, net, empTax, erTax, erCost };
}
