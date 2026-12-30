/**
 * IRS Publication 946 Appendix A percentages as integer thousandths of a percent
 * (3.485% = 3485). Depreciation cents = round-half-up(cost * pct3 / 100000).
 * Source: IRS Publication 946 (2025), Tables A-1 through A-7a.
 */
import { fail } from '../core/errors.ts';

const PCT3 = 100_000n;
const PCT3_HALF = 50_000n;

function pctRow(encoded: string): readonly number[] {
  return encoded.split(',').map((part) => Number(part));
}

/** Half-year 15-year property, Table A-1. */
export const MACRS_15YR_HY_PCT3: readonly number[] = pctRow('5000,9500,8550,7700,6930,6230,5900,5900,5910,5900,5910,5900,5910,5900,5910,2950');

const MQ_5: readonly (readonly number[])[] = [
  pctRow('35000,26000,15600,11010,11010,1380'),
  pctRow('25000,30000,18000,11370,11370,4260'),
  pctRow('15000,34000,20400,12240,11300,7060'),
  pctRow('5000,38000,22800,13680,10940,9580'),
];
const MQ_7: readonly (readonly number[])[] = [
  pctRow('25000,21430,15310,10930,8750,8740,8750,1090'),
  pctRow('17850,23470,16760,11970,8870,8870,8870,3340'),
  pctRow('10710,25510,18220,13020,9300,8850,8860,5530'),
  pctRow('3570,27550,19680,14060,10040,8730,8730,7640'),
];
const MQ_15: readonly (readonly number[])[] = [
  pctRow('8750,9130,8210,7390,6650,5990,5900,5910,5900,5910,5900,5910,5900,5910,5900,740'),
  pctRow('6250,9380,8440,7590,6830,6150,5910,5900,5910,5900,5910,5900,5910,5900,5910,2210'),
  pctRow('3750,9630,8660,7800,7020,6310,5900,5900,5910,5900,5910,5900,5910,5900,5910,3690'),
  pctRow('1250,9880,8890,8000,7200,6480,5900,5900,5900,5910,5900,5910,5900,5910,5900,5170'),
];

const RES_Y1 = pctRow('3485,3182,2879,2576,2273,1970,1667,1364,1061,758,455,152');
const RES_Y28 = pctRow('1970,2273,2576,2879,3182,3485,3636,3636,3636,3636,3636,3636');
const RES_Y29 = pctRow('0,0,0,0,0,0,152,455,758,1061,1364,1667');
const NR_Y1 = pctRow('2461,2247,2033,1819,1605,1391,1177,963,749,535,321,107');
const NR_Y40 = pctRow('107,321,535,749,963,1177,1391,1605,1819,2033,2247,2461');

/** Convert a Pub 946 percentage (thousandths of a percent) to cents, half-up. */
export function pct3ToCents(costCents: bigint, pct3: number): bigint {
  if (!Number.isInteger(pct3) || pct3 < 0) fail('INVALID_INPUT', 'MACRS percentage must be a non-negative integer');
  return (costCents * BigInt(pct3) + PCT3_HALF) / PCT3;
}

function quarterIndex(month: number): number {
  if (!Number.isInteger(month) || month < 1 || month > 12) fail('INVALID_INPUT', 'placed-in-service month must be 1-12');
  return Math.floor((month - 1) / 3);
}

/** Mid-quarter table for 5-, 7-, or 15-year property. */
export function macrsMidQuarterPct3(recoveryYears: 5 | 7 | 15, month: number): readonly number[] {
  const q = quarterIndex(month);
  const table = recoveryYears === 5 ? MQ_5 : recoveryYears === 7 ? MQ_7 : MQ_15;
  const row = table[q];
  if (row === undefined) fail('INVALID_INPUT', 'mid-quarter table missing');
  return row;
}

function residentialMidYears(yearIndex: number, month: number): number {
  const even = yearIndex % 2 === 0;
  if (month <= 6) return even ? Number('3637') : Number('3636');
  return even ? Number('3636') : Number('3637');
}

const RES_LAST_FULL = 28;
const RES_FINAL = 29;
const RES_MID_END = 27;
const NR_LAST_FULL = 39;
const NR_FINAL = 40;

function residentialEdgePct3(yearIndex: number, month: number): number | null {
  if (yearIndex === 1) return RES_Y1[month - 1] ?? 0;
  if (yearIndex === RES_LAST_FULL) return RES_Y28[month - 1] ?? 0;
  if (yearIndex === RES_FINAL) return RES_Y29[month - 1] ?? 0;
  return null;
}

function residentialPct3(yearIndex: number, month: number): number {
  const edge = residentialEdgePct3(yearIndex, month);
  if (edge !== null) return edge;
  if (yearIndex >= 2 && yearIndex <= 9) return Number('3636');
  if (yearIndex >= 10 && yearIndex <= RES_MID_END) return residentialMidYears(yearIndex, month);
  return 0;
}

function nonresPct3(yearIndex: number, month: number): number {
  if (yearIndex === 1) return NR_Y1[month - 1] ?? 0;
  if (yearIndex >= 2 && yearIndex <= NR_LAST_FULL) return Number('2564');
  if (yearIndex === NR_FINAL) return NR_Y40[month - 1] ?? 0;
  return 0;
}

/** Mid-month 27.5-year residential rental percentages for one placed-in-service month. */
export function macrsResidentialPct3(month: number): readonly number[] {
  quarterIndex(month);
  const rows: number[] = [];
  for (let y = 1; y <= RES_FINAL; y += 1) rows.push(residentialPct3(y, month));
  return rows;
}

/** Mid-month 39-year nonresidential real property percentages for one month. */
export function macrsNonresidentialPct3(month: number): readonly number[] {
  quarterIndex(month);
  const rows: number[] = [];
  for (let y = 1; y <= NR_FINAL; y += 1) rows.push(nonresPct3(y, month));
  return rows;
}

/** True when more than 40% of MACRS personal-property basis was placed in service in Q4. */
export function midQuarterApplies(q4BasisCents: bigint, totalBasisCents: bigint): boolean {
  if (totalBasisCents <= 0n) return false;
  const forty = 40n;
  return q4BasisCents * 100n > totalBasisCents * forty;
}
