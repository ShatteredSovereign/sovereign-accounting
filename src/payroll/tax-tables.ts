/**
 * Offline versioned 2025/2026 IRS Pub 15-T percentage-method federal withholding brackets,
 * FICA wage-base caps, Additional Medicare threshold, and FUTA/SUTA defaults.
 */
import { fail } from '../core/errors.ts';
import { FORM_1099_THRESHOLD_CENTS_TY2026 } from '../core/form-1099.ts';
import type { FilingStatus, PayFrequency, PayrollTaxYear } from './types.ts';

/** One annual percentage-method tax bracket (IRS Pub 15-T). */
export interface TaxBracket {
  readonly floorCents: bigint;
  readonly baseTaxCents: bigint;
  readonly rateBps: bigint;
}

/** Full offline tax parameter table for a tax year. */
export interface PayrollTaxTable {
  readonly taxYear: PayrollTaxYear;
  readonly ssRateBps: bigint;
  readonly ssWageBaseCents: bigint;
  readonly medicareRateBps: bigint;
  readonly addlMedicareRateBps: bigint;
  readonly addlMedicareThresholdCents: bigint;
  readonly futaRateBps: bigint;
  readonly futaWageBaseCents: bigint;
  readonly defaultSutaRateBps: number;
  readonly defaultSutaWageBaseCents: bigint;
  readonly standardDeduction: ReadonlyMap<FilingStatus, bigint>;
  readonly brackets: ReadonlyMap<FilingStatus, readonly TaxBracket[]>;
}

/** Optional user overrides for offline tax parameters. */
export interface TaxTableOverride {
  readonly ssWageBaseCents?: bigint;
  readonly futaWageBaseCents?: bigint;
  readonly futaRateBps?: bigint;
  readonly addlMedicareThresholdCents?: bigint;
}

/** Default SUTA rate in basis points (2.70%). */
export const DEFAULT_SUTA_RATE_BPS = 270;
/** Default SUTA wage base in cents ($7,000.00). */
export const DEFAULT_SUTA_WAGE_BASE_CENTS = 700_000n;
/** Annual 1099-NEC reporting threshold for tax years through 2025 ($600.00). */
export const FORM_1099_NEC_THRESHOLD_CENTS = 60_000n;

const TAX_YEAR_2025: PayrollTaxYear = 2025;
const TAX_YEAR_2026: PayrollTaxYear = 2026;

/** 1099-NEC filing threshold in cents for a payroll tax year (TY 2026+: $2,000.00). */
export function form1099NecThresholdCents(taxYear: PayrollTaxYear): bigint {
  return taxYear === TAX_YEAR_2026 ? FORM_1099_THRESHOLD_CENTS_TY2026 : FORM_1099_NEC_THRESHOLD_CENTS;
}
const SS_RATE_BPS = 620n;
const MEDICARE_RATE_BPS = 145n;
const ADDL_MEDICARE_RATE_BPS = 90n;
const ADDL_MEDICARE_THRESHOLD_CENTS = 20_000_000n;
const FUTA_RATE_BPS = 60n;
const FUTA_WAGE_BASE_CENTS = 700_000n;
const SS_CAP_2025 = 17_610_000n;
const SS_CAP_2026 = 18_450_000n;

const PERIODS_BY_FREQ: ReadonlyMap<PayFrequency, number> = new Map<PayFrequency, number>([
  ['weekly', 52],
  ['biweekly', 26],
  ['semimonthly', 24],
  ['monthly', 12],
]);

/** Returns the number of pay periods per year for a pay frequency. */
export function periodsPerYear(freq: PayFrequency): number {
  const n = PERIODS_BY_FREQ.get(freq);
  if (n === undefined) fail('INVALID_INPUT', `Unsupported pay frequency: ${freq}`);
  return n;
}

function parseBracketSpec(spec: string): readonly TaxBracket[] {
  return spec.split(',').map((entry) => {
    const [f, b, r] = entry.split(':');
    return { floorCents: BigInt(f ?? '0'), baseTaxCents: BigInt(b ?? '0'), rateBps: BigInt(r ?? '0') };
  });
}

function buildYearTable(
  taxYear: PayrollTaxYear,
  ssWageBaseCents: bigint,
  stdDed: readonly [bigint, bigint, bigint],
  specs: readonly [string, string, string],
): PayrollTaxTable {
  return {
    taxYear,
    ssRateBps: SS_RATE_BPS,
    ssWageBaseCents,
    medicareRateBps: MEDICARE_RATE_BPS,
    addlMedicareRateBps: ADDL_MEDICARE_RATE_BPS,
    addlMedicareThresholdCents: ADDL_MEDICARE_THRESHOLD_CENTS,
    futaRateBps: FUTA_RATE_BPS,
    futaWageBaseCents: FUTA_WAGE_BASE_CENTS,
    defaultSutaRateBps: DEFAULT_SUTA_RATE_BPS,
    defaultSutaWageBaseCents: DEFAULT_SUTA_WAGE_BASE_CENTS,
    standardDeduction: new Map<FilingStatus, bigint>([
      ['single', stdDed[0]],
      ['married', stdDed[1]],
      ['head_of_household', stdDed[2]],
    ]),
    brackets: new Map<FilingStatus, readonly TaxBracket[]>([
      ['single', parseBracketSpec(specs[0])],
      ['married', parseBracketSpec(specs[1])],
      ['head_of_household', parseBracketSpec(specs[2])],
    ]),
  };
}

const STD_DED_2025: readonly [bigint, bigint, bigint] = [1_500_000n, 3_000_000n, 2_250_000n];
const STD_DED_2026: readonly [bigint, bigint, bigint] = [1_575_000n, 3_150_000n, 2_362_500n];

const SPECS_2025: readonly [string, string, string] = [
  '0:0:1000,1192500:119250:1200,4847500:557850:2200,10335000:1765100:2400,19730000:4019900:3200,25052500:5723100:3500,62635000:18876975:3700',
  '0:0:1000,2385000:238500:1200,9695000:1115700:2200,20670000:3530200:2400,39460000:8039800:3200,50105000:11446200:3500,75160000:20215450:3700',
  '0:0:1000,1700000:170000:1200,6485000:744200:2200,10335000:1591200:2400,19730000:3846000:3200,25050000:5548400:3500,62635000:18703150:3700',
];

const SPECS_2026: readonly [string, string, string] = [
  '0:0:1000,1240000:124000:1200,5040000:580000:2200,10570000:1796600:2400,20177500:4102400:3200,25622500:5844800:3500,64060000:19297925:3700',
  '0:0:1000,2480000:248000:1200,10080000:1160000:2200,21140000:3593200:2400,40355000:8204800:3200,51245000:11689600:3500,76870000:20658350:3700',
  '0:0:1000,1770000:177000:1200,6745000:774000:2200,10570000:1615500:2400,20177500:3921300:3200,25620000:5662900:3500,64060000:19116900:3700',
];

const TABLE_2025 = buildYearTable(TAX_YEAR_2025, SS_CAP_2025, STD_DED_2025, SPECS_2025);
const TABLE_2026 = buildYearTable(TAX_YEAR_2026, SS_CAP_2026, STD_DED_2026, SPECS_2026);

const TABLES = new Map<PayrollTaxYear, PayrollTaxTable>([
  [TAX_YEAR_2025, TABLE_2025],
  [TAX_YEAR_2026, TABLE_2026],
]);

/** Returns the offline payroll tax table for 2025 or 2026, with optional overrides applied. */
export function getPayrollTaxTable(taxYear: PayrollTaxYear, override?: TaxTableOverride): PayrollTaxTable {
  const base = TABLES.get(taxYear);
  if (base === undefined) fail('INVALID_INPUT', `Unsupported payroll tax year: ${String(taxYear)}`);
  if (override === undefined) return base;
  return {
    ...base,
    ssWageBaseCents: override.ssWageBaseCents ?? base.ssWageBaseCents,
    futaWageBaseCents: override.futaWageBaseCents ?? base.futaWageBaseCents,
    futaRateBps: override.futaRateBps ?? base.futaRateBps,
    addlMedicareThresholdCents: override.addlMedicareThresholdCents ?? base.addlMedicareThresholdCents,
  };
}
