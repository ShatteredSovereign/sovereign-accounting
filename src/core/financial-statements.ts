/**
 * Pure financial statements, native 6-column CPA Trial Balance (Unadjusted, AJE/RJE/TJE,
 * Adjusted, Tax), Book-to-Tax M-1/M-3 bridge, and 1099-NEC vendor payment rollup.
 * All amounts are exact bigint cents (FM-018, FM-023). Zero I/O, zero runtime dependencies.
 */
import { fail } from './errors.ts';
import type { AccountClass } from './events.ts';
import { assertCents } from './money.ts';
import type { TrialBalance, TrialBalanceRow } from './reports.ts';

/** Default US Form 1099-NEC reporting threshold in cents ($600.00). */
export const DEFAULT_1099_THRESHOLD_CENTS = 60_000n;

/** One line on an Income Statement or Balance Sheet, signed in its natural display direction. */
export interface StatementLine {
  readonly account: string;
  readonly name: string;
  readonly class: AccountClass;
  readonly amountCents: bigint;
}

/** Profit & Loss / Income Statement derived from a Trial Balance. */
export interface IncomeStatement {
  readonly asOf: string | null;
  readonly revenue: readonly StatementLine[];
  readonly expenses: readonly StatementLine[];
  readonly totalRevenueCents: bigint;
  readonly totalExpenseCents: bigint;
  readonly netIncomeCents: bigint;
}

/** Balance Sheet (or Personal Net Worth statement) with exact accounting-equation tie-out. */
export interface BalanceSheet {
  readonly asOf: string | null;
  readonly assets: readonly StatementLine[];
  readonly liabilities: readonly StatementLine[];
  readonly equity: readonly StatementLine[];
  readonly totalAssetsCents: bigint;
  readonly totalLiabilitiesCents: bigint;
  readonly totalEquityCents: bigint;
  readonly currentNetIncomeCents: bigint;
  readonly totalLiabilitiesAndEquityCents: bigint;
  readonly balanced: boolean;
}

/** Adjustment layer identifier for the native 6-column CPA Trial Balance. */
export type AdjustmentLayer = 'aje' | 'rje' | 'tje';

/** One adjustment line posted to an AJE, RJE, or TJE column (debit positive, credit negative). */
export interface AdjustmentLine {
  readonly account: string;
  readonly layer: AdjustmentLayer;
  readonly amountCents: bigint;
}

/** One row of the native 6-column CPA Trial Balance (all balances debit-positive). */
export interface SixColumnTrialBalanceRow {
  readonly account: string;
  readonly name: string;
  readonly class: AccountClass;
  readonly unadjustedCents: bigint;
  readonly ajeCents: bigint;
  readonly rjeCents: bigint;
  readonly tjeCents: bigint;
  readonly adjustedCents: bigint;
  readonly taxCents: bigint;
}

/** Native 6-column CPA Trial Balance with column-level zero-sum balance checks. */
export interface SixColumnTrialBalance {
  readonly asOf: string | null;
  readonly rows: readonly SixColumnTrialBalanceRow[];
  readonly unadjustedBalanced: boolean;
  readonly adjustedBalanced: boolean;
  readonly taxBalanced: boolean;
}

/** Book-to-Tax M-1/M-3 reconciling item (positive increases taxable income, negative decreases it). */
export interface BookToTaxItem {
  readonly code: string;
  readonly description: string;
  readonly kind: 'permanent' | 'temporary';
  readonly amountCents: bigint;
}

/** Book-to-Tax M-1/M-3 reconciliation bridge with exact arithmetic tie-out. */
export interface BookToTaxBridge {
  readonly bookNetIncomeCents: bigint;
  readonly permanentItems: readonly BookToTaxItem[];
  readonly temporaryItems: readonly BookToTaxItem[];
  readonly totalPermanentCents: bigint;
  readonly totalTemporaryCents: bigint;
  readonly taxableIncomeCents: bigint;
}

/** One payment to a contractor/vendor for 1099-NEC tracking. */
export interface VendorPayment {
  readonly vendorId: string;
  readonly vendorName: string;
  readonly amountCents: bigint;
  readonly reportableCategory: boolean;
  /** Spec D payment category. Defaults to general_services when omitted. */
  readonly category?: 'general_services' | 'attorneys_fees' | 'attorney_gross_proceeds' | 'medical_health_care' | 'rents';
  /** §6050W payment-card / TPN cents excluded from the 1099-NEC/MISC eligible total. */
  readonly excluded6050wCardCents?: bigint;
}

/** Aggregated vendor payment summary with 1099-NEC reporting flag. */
export interface Vendor1099Summary {
  readonly vendorId: string;
  readonly vendorName: string;
  readonly totalPaidCents: bigint;
  readonly paymentCount: number;
  readonly reportable1099: boolean;
}

function sumLines(lines: readonly StatementLine[]): bigint {
  return lines.reduce((acc, item) => acc + item.amountCents, 0n);
}

function toStatementLines(
  rows: readonly TrialBalanceRow[],
  cls: AccountClass,
  invertCredit: boolean,
): StatementLine[] {
  return rows
    .filter((r) => r.class === cls)
    .map((r) => ({
      account: r.account,
      name: r.name,
      class: r.class,
      amountCents: invertCredit ? -r.balanceCents : r.balanceCents,
    }));
}

/** Build an exact-cent Income Statement (P&L) from a Trial Balance. */
export function buildIncomeStatement(tb: TrialBalance): IncomeStatement {
  const revenue = toStatementLines(tb.rows, 'R', true);
  const expenses = toStatementLines(tb.rows, 'X', false);
  const totalRevenueCents = sumLines(revenue);
  const totalExpenseCents = sumLines(expenses);
  return {
    asOf: tb.asOf,
    revenue,
    expenses,
    totalRevenueCents,
    totalExpenseCents,
    netIncomeCents: totalRevenueCents - totalExpenseCents,
  };
}

/** Build an exact-cent Balance Sheet (or Personal Net Worth statement) with conservation check. */
export function buildBalanceSheet(tb: TrialBalance): BalanceSheet {
  const assets = toStatementLines(tb.rows, 'A', false);
  const liabilities = toStatementLines(tb.rows, 'L', true);
  const equity = toStatementLines(tb.rows, 'E', true);
  const pnl = buildIncomeStatement(tb);
  const totalAssetsCents = sumLines(assets);
  const totalLiabilitiesCents = sumLines(liabilities);
  const totalEquityCents = sumLines(equity);
  const totalLiabilitiesAndEquityCents = totalLiabilitiesCents + totalEquityCents + pnl.netIncomeCents;
  return {
    asOf: tb.asOf,
    assets,
    liabilities,
    equity,
    totalAssetsCents,
    totalLiabilitiesCents,
    totalEquityCents,
    currentNetIncomeCents: pnl.netIncomeCents,
    totalLiabilitiesAndEquityCents,
    balanced: totalAssetsCents === totalLiabilitiesAndEquityCents,
  };
}

function indexAdjustments(
  adjustments: readonly AdjustmentLine[],
  knownAccounts: ReadonlySet<string>,
): Map<string, { aje: bigint; rje: bigint; tje: bigint }> {
  const byAccount = new Map<string, { aje: bigint; rje: bigint; tje: bigint }>();
  for (const adj of adjustments) {
    if (!knownAccounts.has(adj.account)) {
      fail('NOT_FOUND', `adjustment references unknown account "${adj.account}"`);
    }
    assertCents(adj.amountCents, 'adjustment amountCents');
    const slot = byAccount.get(adj.account) ?? { aje: 0n, rje: 0n, tje: 0n };
    slot[adj.layer] += adj.amountCents;
    byAccount.set(adj.account, slot);
  }
  return byAccount;
}

/**
 * Build a native 6-column CPA Trial Balance (Unadjusted, AJE, RJE, TJE, Adjusted, Tax)
 * and verify zero-sum balance on Unadjusted, Adjusted, and Tax columns.
 */
export function buildSixColumnTrialBalance(
  unadjusted: TrialBalance,
  adjustments: readonly AdjustmentLine[],
): SixColumnTrialBalance {
  const known = new Set(unadjusted.rows.map((r) => r.account));
  const byAccount = indexAdjustments(adjustments, known);
  const rows: SixColumnTrialBalanceRow[] = unadjusted.rows.map((r) => {
    const delta = byAccount.get(r.account) ?? { aje: 0n, rje: 0n, tje: 0n };
    const adjustedCents = r.balanceCents + delta.aje + delta.rje;
    const taxCents = adjustedCents + delta.tje;
    return {
      account: r.account,
      name: r.name,
      class: r.class,
      unadjustedCents: r.balanceCents,
      ajeCents: delta.aje,
      rjeCents: delta.rje,
      tjeCents: delta.tje,
      adjustedCents,
      taxCents,
    };
  });
  const sumCol = (pick: (r: SixColumnTrialBalanceRow) => bigint): bigint =>
    rows.reduce((acc, r) => acc + pick(r), 0n);
  return {
    asOf: unadjusted.asOf,
    rows,
    unadjustedBalanced: sumCol((r) => r.unadjustedCents) === 0n,
    adjustedBalanced: sumCol((r) => r.adjustedCents) === 0n,
    taxBalanced: sumCol((r) => r.taxCents) === 0n,
  };
}

/** Build a deterministic Book-to-Tax M-1/M-3 bridge from book net income and reconciling items. */
export function buildBookToTaxBridge(
  bookNetIncomeCents: bigint,
  items: readonly BookToTaxItem[],
): BookToTaxBridge {
  assertCents(bookNetIncomeCents, 'bookNetIncomeCents');
  const permanentItems: BookToTaxItem[] = [];
  const temporaryItems: BookToTaxItem[] = [];
  for (const item of items) {
    assertCents(item.amountCents, `M-1 item ${item.code}`);
    if (item.kind === 'permanent') permanentItems.push(item);
    else temporaryItems.push(item);
  }
  const totalPermanentCents = permanentItems.reduce((a, i) => a + i.amountCents, 0n);
  const totalTemporaryCents = temporaryItems.reduce((a, i) => a + i.amountCents, 0n);
  return {
    bookNetIncomeCents,
    permanentItems,
    temporaryItems,
    totalPermanentCents,
    totalTemporaryCents,
    taxableIncomeCents: bookNetIncomeCents + totalPermanentCents + totalTemporaryCents,
  };
}

function accumulateVendorPayment(
  map: Map<string, { name: string; total: bigint; count: number }>,
  p: VendorPayment,
): void {
  assertCents(p.amountCents, 'vendor payment amountCents');
  if (p.amountCents < 0n) fail('INVALID_INPUT', `negative vendor payment for "${p.vendorId}"`);
  if (!p.reportableCategory) return;
  const prev = map.get(p.vendorId) ?? { name: p.vendorName, total: 0n, count: 0 };
  map.set(p.vendorId, { name: prev.name, total: prev.total + p.amountCents, count: prev.count + 1 });
}

/** Roll up reportable vendor payments in integer cents and flag 1099-NEC filing candidates. */
export function rollup1099Vendors(
  payments: readonly VendorPayment[],
  thresholdCents: bigint = DEFAULT_1099_THRESHOLD_CENTS,
): readonly Vendor1099Summary[] {
  assertCents(thresholdCents, 'thresholdCents');
  if (thresholdCents <= 0n) fail('INVALID_INPUT', '1099 thresholdCents must be positive');
  const map = new Map<string, { name: string; total: bigint; count: number }>();
  for (const p of payments) accumulateVendorPayment(map, p);
  return [...map.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([vendorId, v]) => ({
      vendorId,
      vendorName: v.name,
      totalPaidCents: v.total,
      paymentCount: v.count,
      reportable1099: v.total >= thresholdCents,
    }));
}
