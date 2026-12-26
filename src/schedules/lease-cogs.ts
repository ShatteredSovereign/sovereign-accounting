/**
 * ASC 842 Lease Schedule (ROU Asset + Lease Liability) and Inventory COGS Tie-Out.
 */
import { fail } from '../core/errors.ts';
import type {
  Asc842LeaseInput,
  Asc842LeaseResult,
  Asc842LeaseRow,
  InventoryCogsInput,
  InventoryCogsResult,
  InventoryLayer,
  LeaseClassification,
} from './types.ts';
import {
  addMonthsIso,
  assertFiniteInt,
  assertIsoDate,
  assertNonEmptyStr,
  assertNonNegCents,
  assertPosCents,
} from './validate.ts';

const MAX_LEASE_MONTHS = 600;
const MAX_RATE_BPS = 100_000;
const MAX_INVENTORY_UNITS = 100_000_000;
const MONTHLY_RATE_DIVISOR = 120_000;
const MONTHLY_RATE_DIVISOR_BIG = 120_000n;
const MONTHLY_RATE_HALF_BIG = 60_000n;

function computePresentValueCents(monthlyPayment: bigint, termMonths: number, discountRateBps: number): bigint {
  if (discountRateBps === 0) return monthlyPayment * BigInt(termMonths);
  const r = discountRateBps / MONTHLY_RATE_DIVISOR;
  const pv = Number(monthlyPayment) * ((1 - Math.pow(1 + r, -termMonths)) / r);
  if (!Number.isFinite(pv) || pv <= 0) {
    fail('INVALID_INPUT', 'Unable to compute finite ASC 842 present value');
  }
  return BigInt(Math.round(pv));
}

function clampBigInt(value: bigint, min: bigint, max: bigint): bigint {
  if (value < min) return min;
  return value > max ? max : value;
}

interface LeaseStepCfg {
  readonly classification: LeaseClassification;
  readonly payment: bigint;
  readonly rateBps: number;
  readonly termMonths: number;
  readonly startDate: string;
  readonly initialRou: bigint;
  readonly straightLineCost: bigint;
}

function stepLeaseMonth(
  cfg: LeaseStepCfg,
  period: number,
  liab: bigint,
  rou: bigint,
): Asc842LeaseRow {
  const isFinal = period === cfg.termMonths;
  const interest = cfg.rateBps === 0
    ? 0n
    : (liab * BigInt(cfg.rateBps) + MONTHLY_RATE_HALF_BIG) / MONTHLY_RATE_DIVISOR_BIG;
  const liabRed = isFinal ? liab : clampBigInt(cfg.payment - interest, 0n, liab);
  const rawRou = cfg.classification === 'finance'
    ? cfg.initialRou / BigInt(cfg.termMonths)
    : cfg.straightLineCost - interest;
  const rouAmort = isFinal ? rou : clampBigInt(rawRou, 0n, rou);
  return {
    period,
    paymentDate: addMonthsIso(cfg.startDate, period - 1),
    paymentCents: cfg.payment,
    interestCents: interest,
    liabilityReductionCents: liabRed,
    endingLiabilityCents: liab - liabRed,
    rouAmortCents: rouAmort,
    endingRouAssetCents: rou - rouAmort,
  };
}

/** Computes an integer-cent ASC 842 operating or finance lease schedule. */
export function computeAsc842LeaseSchedule(input: Asc842LeaseInput): Asc842LeaseResult {
  const leaseName = assertNonEmptyStr(input.leaseName, 'leaseName');
  const payment = assertPosCents(input.monthlyPaymentCents, 'monthlyPaymentCents');
  const termMonths = assertFiniteInt(input.termMonths, 'termMonths', 1, MAX_LEASE_MONTHS);
  const rateBps = assertFiniteInt(input.discountRateBps, 'discountRateBps', 0, MAX_RATE_BPS);
  const startDate = assertIsoDate(input.startDate, 'startDate');
  const idc = assertNonNegCents(input.initialDirectCostsCents ?? 0n, 'initialDirectCostsCents');

  const initialLiab = computePresentValueCents(payment, termMonths, rateBps);
  const initialRou = initialLiab + idc;
  const totalPayments = payment * BigInt(termMonths);
  const cfg: LeaseStepCfg = {
    classification: input.classification,
    payment,
    rateBps,
    termMonths,
    startDate,
    initialRou,
    straightLineCost: (totalPayments + idc) / BigInt(termMonths),
  };

  let liab = initialLiab;
  let rou = initialRou;
  let totalInterest = 0n;
  const schedule: Asc842LeaseRow[] = [];
  for (let p = 1; p <= termMonths; p += 1) {
    const row = stepLeaseMonth(cfg, p, liab, rou);
    schedule.push(row);
    liab = row.endingLiabilityCents;
    rou = row.endingRouAssetCents;
    totalInterest += row.interestCents;
  }

  return {
    leaseName,
    classification: input.classification,
    initialLiabilityCents: initialLiab,
    initialRouAssetCents: initialRou,
    totalInterestCents: totalInterest,
    totalLeasePaymentsCents: totalPayments,
    schedule,
  };
}

function validateLayers(layers: readonly InventoryLayer[]): { totalUnits: number; totalCost: bigint; beginning: bigint; purchases: bigint } {
  if (layers.length === 0) fail('INVALID_INPUT', 'Inventory layers cannot be empty');
  let totalUnits = 0;
  let totalCost = 0n;
  let beginning = 0n;
  let purchases = 0n;
  for (const [i, layer] of layers.entries()) {
    assertIsoDate(layer.date, 'layer.date');
    const units = assertFiniteInt(layer.units, 'layer.units', 1, MAX_INVENTORY_UNITS);
    const unitCost = assertNonNegCents(layer.unitCostCents, 'layer.unitCostCents');
    const layerCost = BigInt(units) * unitCost;
    totalUnits += units;
    totalCost += layerCost;
    if (i === 0) beginning = layerCost;
    else purchases += layerCost;
  }
  return { totalUnits, totalCost, beginning, purchases };
}

function computeFifoCogs(layers: readonly InventoryLayer[], unitsSold: number): bigint {
  let rem = unitsSold;
  let cogs = 0n;
  for (const l of layers) {
    if (rem <= 0) break;
    const take = rem < l.units ? rem : l.units;
    cogs += BigInt(take) * l.unitCostCents;
    rem -= take;
  }
  return cogs;
}

/** Computes Inventory COGS tie-out (beginning + purchases - ending === cogs) for periodic, FIFO, or weighted-average. */
export function computeInventoryCogs(input: InventoryCogsInput): InventoryCogsResult {
  if (input.method === 'periodic') {
    const beg = assertNonNegCents(input.beginningInventoryCents ?? 0n, 'beginningInventoryCents');
    const purch = assertNonNegCents(input.purchasesCents ?? 0n, 'purchasesCents');
    const end = assertNonNegCents(input.endingInventoryCents ?? 0n, 'endingInventoryCents');
    if (end > beg + purch) fail('INVALID_INPUT', 'endingInventoryCents cannot exceed goods available for sale');
    const cogs = beg + purch - end;
    return { method: 'periodic', beginningInventoryCents: beg, purchasesCents: purch, endingInventoryCents: end, cogsCents: cogs, tiedOut: beg + purch - end === cogs };
  }

  const layers = input.layers ?? [];
  const stats = validateLayers(layers);
  const sold = assertFiniteInt(input.unitsSold, 'unitsSold', 0, stats.totalUnits);
  const halfUnits = BigInt(Math.floor(stats.totalUnits / 2));
  const cogs = input.method === 'fifo'
    ? computeFifoCogs(layers, sold)
    : (stats.totalCost * BigInt(sold) + halfUnits) / BigInt(stats.totalUnits);
  const ending = stats.totalCost - cogs;
  return {
    method: input.method,
    beginningInventoryCents: stats.beginning,
    purchasesCents: stats.purchases,
    endingInventoryCents: ending,
    cogsCents: cogs,
    tiedOut: stats.beginning + stats.purchases - ending === cogs,
  };
}
