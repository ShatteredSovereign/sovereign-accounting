/**
 * Fixed Assets, Straight-Line & MACRS Depreciation, and Disposal Gain/Loss + §1245 Recapture.
 */
import { fail } from '../core/errors.ts';
import type {
  AssetDisposalInput,
  AssetDisposalResult,
  DepreciationYearRow,
  FixedAssetInput,
} from './types.ts';
import {
  macrsMidQuarterPct3,
  macrsNonresidentialPct3,
  macrsResidentialPct3,
  MACRS_15YR_HY_PCT3,
  pct3ToCents,
} from './macrs-tables.ts';
import {
  assertFiniteInt,
  assertIsoDate,
  assertNonEmptyStr,
  assertNonNegCents,
  assertPosCents,
  buildBalancedJe,
} from './validate.ts';

const MACRS_5YR_BPS: readonly number[] = [2000, 3200, 1920, 1152, 1152, 576];
const MACRS_7YR_BPS: readonly number[] = [1429, 2449, 1749, 1249, 893, 892, 893, 446];
const BPS_DENOM = 10_000n;
const BPS_HALF = 5_000n;
const MIN_PIS_YEAR = 1970;
const MAX_PIS_YEAR = 2200;
const MAX_USEFUL_LIFE_YEARS = 50;

function placedMonth(asset: FixedAssetInput): number {
  return assertFiniteInt(asset.placedInServiceMonth ?? 1, 'placedInServiceMonth', 1, 12);
}

function macrsPct3Table(asset: FixedAssetInput): readonly number[] | null {
  if (asset.method === 'macrs-15yr') return MACRS_15YR_HY_PCT3;
  if (asset.method === 'macrs-5yr-mq') return macrsMidQuarterPct3(5, placedMonth(asset));
  if (asset.method === 'macrs-7yr-mq') return macrsMidQuarterPct3(7, placedMonth(asset));
  if (asset.method === 'macrs-15yr-mq') return macrsMidQuarterPct3(15, placedMonth(asset));
  if (asset.method === 'macrs-27.5yr') return macrsResidentialPct3(placedMonth(asset));
  if (asset.method === 'macrs-39yr') return macrsNonresidentialPct3(placedMonth(asset));
  return null;
}

function computePct3Schedule(cost: bigint, startYear: number, table: readonly number[]): DepreciationYearRow[] {
  const rows: DepreciationYearRow[] = [];
  let accum = 0n;
  for (const [i, pct3] of table.entries()) {
    const isLast = i === table.length - 1;
    const depr = isLast ? cost - accum : pct3ToCents(cost, pct3);
    accum += depr;
    rows.push({
      yearIndex: i + 1,
      taxYear: startYear + i,
      depreciationCents: depr,
      accumDeprCents: accum,
      endingBookValueCents: cost - accum,
    });
  }
  return rows;
}

function computeMacrsSchedule(
  cost: bigint,
  startYear: number,
  tableBps: readonly number[],
): DepreciationYearRow[] {
  const rows: DepreciationYearRow[] = [];
  let accum = 0n;
  for (const [i, bps] of tableBps.entries()) {
    const isLast = i === tableBps.length - 1;
    const depr = isLast ? cost - accum : (cost * BigInt(bps) + BPS_HALF) / BPS_DENOM;
    accum += depr;
    rows.push({
      yearIndex: i + 1,
      taxYear: startYear + i,
      depreciationCents: depr,
      accumDeprCents: accum,
      endingBookValueCents: cost - accum,
    });
  }
  return rows;
}

/** Computes an integer-cent depreciation schedule (straight-line or IRS half-year MACRS 5/7yr). */
export function computeDepreciationSchedule(asset: FixedAssetInput): readonly DepreciationYearRow[] {
  assertNonEmptyStr(asset.assetId, 'assetId');
  assertNonEmptyStr(asset.name, 'name');
  const startYear = assertFiniteInt(asset.placedInServiceYear, 'placedInServiceYear', MIN_PIS_YEAR, MAX_PIS_YEAR);
  const cost = assertPosCents(asset.costCents, 'costCents');
  const salvage = assertNonNegCents(asset.salvageCents ?? 0n, 'salvageCents');
  if (salvage > cost) fail('INVALID_INPUT', 'salvageCents cannot exceed costCents');

  if (asset.method === 'macrs-5yr') return computeMacrsSchedule(cost, startYear, MACRS_5YR_BPS);
  if (asset.method === 'macrs-7yr') return computeMacrsSchedule(cost, startYear, MACRS_7YR_BPS);
  const pct = macrsPct3Table(asset);
  if (pct !== null) return computePct3Schedule(cost, startYear, pct);

  const life = assertFiniteInt(asset.usefulLifeYears, 'usefulLifeYears', 1, MAX_USEFUL_LIFE_YEARS);
  const base = cost - salvage;
  const rows: DepreciationYearRow[] = [];
  let accum = 0n;
  for (let i = 0; i < life; i += 1) {
    const isLast = i === life - 1;
    const depr = isLast ? base - accum : base / BigInt(life);
    accum += depr;
    rows.push({
      yearIndex: i + 1,
      taxYear: startYear + i,
      depreciationCents: depr,
      accumDeprCents: accum,
      endingBookValueCents: cost - accum,
    });
  }
  return rows;
}

function resolveDisposalAccounts(accts: AssetDisposalInput['accounts']): {
  readonly cash: string; readonly accum: string; readonly asset: string; readonly gainLoss: string;
} {
  return {
    cash: accts?.cashAccount ?? '1010',
    accum: accts?.accumDeprAccount ?? '1690',
    asset: accts?.assetAccount ?? '1600',
    gainLoss: accts?.gainLossAccount ?? '7900',
  };
}

function computeRecapture(gainOrLoss: bigint, accum: bigint, is1245: boolean): bigint {
  if (!is1245 || gainOrLoss <= 0n) return 0n;
  return gainOrLoss < accum ? gainOrLoss : accum;
}

/** Computes asset disposal gain/loss, Section 1245 recapture, and a balanced disposal JE proposal. */
export function computeAssetDisposal(input: AssetDisposalInput): AssetDisposalResult {
  const assetId = assertNonEmptyStr(input.assetId, 'assetId');
  const assetName = assertNonEmptyStr(input.assetName, 'assetName');
  const disposalDate = assertIsoDate(input.disposalDate, 'disposalDate');
  const cost = assertPosCents(input.costCents, 'costCents');
  const accum = assertNonNegCents(input.accumDeprCents, 'accumDeprCents');
  const proceeds = assertNonNegCents(input.proceedsCents, 'proceedsCents');
  if (accum > cost) fail('INVALID_INPUT', 'accumDeprCents cannot exceed costCents (over-depreciated asset)');

  const adjustedBasis = cost - accum;
  const gainOrLoss = proceeds - adjustedBasis;
  const recapture = computeRecapture(gainOrLoss, accum, input.isSection1245Property ?? true);
  const capitalGain = gainOrLoss > 0n ? gainOrLoss - recapture : 0n;
  const accts = resolveDisposalAccounts(input.accounts);
  const disposalJe = buildBalancedJe(`Disposal of fixed asset ${assetId} (${assetName})`, disposalDate, [
    { account: accts.cash, amountCents: proceeds, memo: 'Disposal proceeds' },
    { account: accts.accum, amountCents: accum, memo: 'Remove accumulated depreciation' },
    { account: accts.asset, amountCents: -cost, memo: 'Remove original asset cost' },
    { account: accts.gainLoss, amountCents: -gainOrLoss, memo: gainOrLoss >= 0n ? 'Gain on disposal' : 'Loss on disposal' },
  ]);

  return {
    assetId, assetName, adjustedBasisCents: adjustedBasis, proceedsCents: proceeds,
    gainOrLossCents: gainOrLoss, section1245RecaptureCents: recapture,
    capitalGainCents: capitalGain, section1245Flag: recapture > 0n, disposalJe,
  };
}
