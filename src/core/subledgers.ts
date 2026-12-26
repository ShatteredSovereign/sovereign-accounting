/**
 * Pure AR/AP subledgers: Customer Invoices, Vendor Bills, exact-cent Aging Buckets,
 * W-9 compliance checks, and 1099-NEC exclusions (FM-018, FM-023). Zero I/O.
 */
import { fail } from './errors.ts';
import { DEFAULT_1099_THRESHOLD_CENTS, type VendorPayment } from './financial-statements.ts';
import {
  backupWithholdingCentsFor,
  corpExemptionApplies,
  evaluate1099Filing,
  type Form1099EntityType,
  type Form1099PaymentCategory,
} from './form-1099.ts';
import { assertCents } from './money.ts';
import { isoDate } from './validate.ts';

const MS_PER_DAY = 86_400_000;
const BUCKET_30 = 30;
const BUCKET_60 = 60;
const BUCKET_90 = 90;

/** One open or paid AR invoice or AP bill document. */
export interface SubledgerDoc {
  readonly docId: string;
  readonly partyId: string;
  readonly partyName: string;
  readonly issueDate: string;
  readonly dueDate: string;
  readonly totalCents: bigint;
  readonly paidCents: bigint;
  readonly voided?: boolean;
}

/** Exact-cent aging summary across standard CPA buckets (Current, 1-30, 31-60, 61-90, 90+). */
export interface AgingBuckets {
  readonly currentCents: bigint;
  readonly days1to30Cents: bigint;
  readonly days31to60Cents: bigint;
  readonly days61to90Cents: bigint;
  readonly over90Cents: bigint;
  readonly totalOpenCents: bigint;
}

/** Per-party aging row plus overall subledger aging summary. */
export interface AgingReport {
  readonly asOf: string;
  readonly kind: 'ar' | 'ap';
  readonly parties: readonly ({ readonly partyId: string; readonly partyName: string } & AgingBuckets)[];
  readonly totals: AgingBuckets;
}

/** Vendor tax-compliance profile for W-9 tracking and 1099-NEC exclusions. */
export interface VendorProfile {
  readonly vendorId: string;
  readonly name: string;
  readonly w9OnFile: boolean;
  readonly entityType: Form1099EntityType;
  readonly exclude1099: boolean;
  readonly excludeReason?: string;
}

/** Compliance check result for one vendor paid during the tax year. */
export interface Vendor1099ComplianceRow {
  readonly vendorId: string;
  readonly name: string;
  readonly totalPaidCents: bigint;
  readonly reportable1099: boolean;
  readonly excluded: boolean;
  readonly excludeReason: string | null;
  readonly missingW9: boolean;
  readonly corpExemptApplied: boolean;
  readonly reportedAmountCents: bigint;
  readonly backupWithholdingCents: bigint;
}

function daysPastDue(dueDate: string, asOfDate: string): number {
  const dueMs = Date.parse(`${isoDate(dueDate)}T00:00:00Z`);
  const asOfMs = Date.parse(`${isoDate(asOfDate)}T00:00:00Z`);
  return Math.floor((asOfMs - dueMs) / MS_PER_DAY);
}

function emptyBuckets(): {
  currentCents: bigint;
  days1to30Cents: bigint;
  days31to60Cents: bigint;
  days61to90Cents: bigint;
  over90Cents: bigint;
  totalOpenCents: bigint;
} {
  return {
    currentCents: 0n,
    days1to30Cents: 0n,
    days31to60Cents: 0n,
    days61to90Cents: 0n,
    over90Cents: 0n,
    totalOpenCents: 0n,
  };
}

function addToBucket(target: ReturnType<typeof emptyBuckets>, openCents: bigint, overdueDays: number): void {
  target.totalOpenCents += openCents;
  if (overdueDays <= 0) target.currentCents += openCents;
  else if (overdueDays <= BUCKET_30) target.days1to30Cents += openCents;
  else if (overdueDays <= BUCKET_60) target.days31to60Cents += openCents;
  else if (overdueDays <= BUCKET_90) target.days61to90Cents += openCents;
  else target.over90Cents += openCents;
}

function openBalanceCents(doc: SubledgerDoc): bigint {
  assertCents(doc.totalCents, `${doc.docId} totalCents`);
  assertCents(doc.paidCents, `${doc.docId} paidCents`);
  if (doc.totalCents < 0n || doc.paidCents < 0n || doc.paidCents > doc.totalCents) {
    fail('INVALID_INPUT', `invalid total/paid cents on subledger doc "${doc.docId}"`);
  }
  return doc.voided === true ? 0n : doc.totalCents - doc.paidCents;
}

/**
 * Compute an exact-cent AR or AP aging report across Current, 1-30, 31-60, 61-90, and 90+ buckets.
 * Guarantees exact conservation: sum of all five buckets === totalOpenCents.
 */
export function computeSubledgerAging(
  kind: 'ar' | 'ap',
  docs: readonly SubledgerDoc[],
  asOf: string,
): AgingReport {
  const asOfDate = isoDate(asOf);
  const byParty = new Map<string, { name: string; buckets: ReturnType<typeof emptyBuckets> }>();
  const totals = emptyBuckets();
  for (const doc of docs) {
    isoDate(doc.issueDate);
    const open = openBalanceCents(doc);
    if (open === 0n) continue;
    const overdue = daysPastDue(doc.dueDate, asOfDate);
    const slot = byParty.get(doc.partyId) ?? { name: doc.partyName, buckets: emptyBuckets() };
    addToBucket(slot.buckets, open, overdue);
    addToBucket(totals, open, overdue);
    byParty.set(doc.partyId, slot);
  }
  const parties = [...byParty.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([partyId, v]) => ({ partyId, partyName: v.name, ...v.buckets }));
  return { asOf: asOfDate, kind, parties, totals };
}

/**
 * Evaluate 1099-NEC compliance across vendors: honors explicit exclusions (e.g. C-Corp / S-Corp /
 * card processor payments) and flags reportable contractors missing a W-9 on file.
 */
interface VendorPayTotals {
  eligibleCents: bigint;
  excluded6050wCardCents: bigint;
  category: Form1099PaymentCategory;
}

function emptyPayTotals(): VendorPayTotals {
  return { eligibleCents: 0n, excluded6050wCardCents: 0n, category: 'general_services' };
}

function addPayment(totals: Map<string, VendorPayTotals>, p: VendorPayment): void {
  assertCents(p.amountCents, 'payment amountCents');
  if (p.amountCents < 0n) fail('INVALID_INPUT', `negative payment for vendor "${p.vendorId}"`);
  const card = p.excluded6050wCardCents ?? 0n;
  assertCents(card, 'excluded6050wCardCents');
  if (card < 0n) fail('INVALID_INPUT', `negative excluded6050wCardCents for vendor "${p.vendorId}"`);
  if (!p.reportableCategory) return;
  const prev = totals.get(p.vendorId) ?? emptyPayTotals();
  totals.set(p.vendorId, {
    eligibleCents: prev.eligibleCents + p.amountCents,
    excluded6050wCardCents: prev.excluded6050wCardCents + card,
    category: p.category ?? prev.category,
  });
}

function sumReportablePayments(payments: readonly VendorPayment[]): Map<string, VendorPayTotals> {
  const totals = new Map<string, VendorPayTotals>();
  for (const p of payments) addPayment(totals, p);
  return totals;
}

function filingForVendor(
  vendor: VendorProfile,
  paid: VendorPayTotals,
  taxYear: number | undefined,
): ReturnType<typeof evaluate1099Filing> | null {
  if (taxYear === undefined) return null;
  return evaluate1099Filing({
    taxYear,
    entityType: vendor.entityType,
    category: paid.category,
    eligibleCents: paid.eligibleCents,
    excluded6050wCardCents: paid.excluded6050wCardCents,
    w9OnFile: vendor.w9OnFile,
  });
}

function vendorIsReportable(
  paid: VendorPayTotals,
  thresholdCents: bigint,
  filing: ReturnType<typeof evaluate1099Filing> | null,
  excluded: boolean,
): boolean {
  if (excluded) return false;
  if (filing !== null) return filing.reportable;
  return paid.eligibleCents >= thresholdCents;
}

function toComplianceRow(
  vendor: VendorProfile,
  paid: VendorPayTotals,
  thresholdCents: bigint,
  taxYear: number | undefined,
): Vendor1099ComplianceRow {
  const filing = filingForVendor(vendor, paid, taxYear);
  const corpExemptApplied = filing?.corpExemptApplied ?? corpExemptionApplies(vendor.entityType, paid.category);
  const excluded = vendor.exclude1099 || corpExemptApplied;
  const reportable1099 = vendorIsReportable(paid, thresholdCents, filing, excluded);
  const missingW9 = reportable1099 && !vendor.w9OnFile;
  return {
    vendorId: vendor.vendorId,
    name: vendor.name,
    totalPaidCents: paid.eligibleCents,
    reportable1099,
    excluded,
    excludeReason: excluded ? (vendor.excludeReason ?? `${vendor.entityType} exemption`) : null,
    missingW9,
    corpExemptApplied,
    reportedAmountCents: reportable1099 ? paid.eligibleCents : 0n,
    backupWithholdingCents: backupWithholdingCentsFor(paid.eligibleCents, missingW9),
  };
}

/** Evaluate 1099-NEC compliance across vendors, honoring exclusions and flagging missing W-9s. */
export function evaluate1099Compliance(
  vendors: readonly VendorProfile[],
  payments: readonly VendorPayment[],
  thresholdCents: bigint = DEFAULT_1099_THRESHOLD_CENTS,
  taxYear?: number,
): readonly Vendor1099ComplianceRow[] {
  assertCents(thresholdCents, 'thresholdCents');
  if (thresholdCents <= 0n) fail('INVALID_INPUT', 'thresholdCents must be positive');
  const totals = sumReportablePayments(payments);
  return [...vendors]
    .sort((a, b) => (a.vendorId < b.vendorId ? -1 : a.vendorId > b.vendorId ? 1 : 0))
    .map((v) => toComplianceRow(v, totals.get(v.vendorId) ?? emptyPayTotals(), thresholdCents, taxYear));
}
