/**
 * Domain types and constants for client bookkeeping-software exports
 * (QuickBooks Desktop IIF, QuickBooks Online CSV, Xero CSV, Generic Balanced GL CSV)
 * and the versioned TaxSummaryJson handoff contract.
 */
import type { AccountClass, EntryKind, NormalSide } from '../core/events.ts';

/** Supported bookkeeping and tax-handoff export formats. */
export type ExportFormat =
  | 'qbd-iif'
  | 'qbo-csv'
  | 'xero-csv'
  | 'wave-csv'
  | 'freshbooks-csv'
  | 'generic-csv'
  | 'tax-summary-json';

/** Supported document types for bookkeeping exports. */
export type ExportDocumentType = 'aje' | 'coa' | 'tb' | 'tax-summary';

/** All supported export format identifiers. */
export const EXPORT_FORMATS: readonly ExportFormat[] = [
  'qbd-iif',
  'qbo-csv',
  'xero-csv',
  'wave-csv',
  'freshbooks-csv',
  'generic-csv',
  'tax-summary-json',
] as const;

/** All supported export document type identifiers. */
export const EXPORT_DOCUMENT_TYPES: readonly ExportDocumentType[] = [
  'aje',
  'coa',
  'tb',
  'tax-summary',
] as const;

/** Current version of the TaxSummaryJson handoff schema. */
export const TAX_SUMMARY_SCHEMA_VERSION = '1.0' as const;

/** Maximum allowed imbalance in cents when penny tolerance is explicitly enabled. */
export const MAX_PENNY_TOLERANCE_CENTS = 1n;

/** Default currency code for exported tax summaries. */
export const DEFAULT_CURRENCY = 'USD';

/** Account record used by chart-of-accounts exporters. */
export interface ExportAccount {
  readonly number: string;
  readonly name: string;
  readonly class: AccountClass;
  readonly normal: NormalSide;
  readonly description?: string;
  readonly taxCategory?: string;
  readonly iifType?: string;
  readonly qboType?: string;
  readonly qboDetailType?: string;
  readonly xeroType?: string;
  readonly xeroTaxCode?: string;
}

/** Single debit or credit posting line in an exported journal entry. */
export interface ExportJournalLine {
  readonly accountNumber: string;
  readonly accountName: string;
  readonly debitCents: bigint;
  readonly creditCents: bigint;
  readonly memo?: string;
  readonly entityName?: string;
  readonly taxRate?: string;
  readonly trackingName?: string;
  readonly trackingOption?: string;
}

/** Balanced journal entry (typically an AJE) ready for export. */
export interface ExportJournalEntry {
  readonly entryNo: string;
  readonly date: string;
  readonly kind: EntryKind;
  readonly memo: string;
  readonly lines: readonly ExportJournalLine[];
}

/** Single account balance row in an exported trial balance. */
export interface ExportTrialBalanceRow {
  readonly accountNumber: string;
  readonly accountName: string;
  readonly class: AccountClass;
  readonly normal: NormalSide;
  readonly debitCents: bigint;
  readonly creditCents: bigint;
  readonly balanceCents: bigint;
  readonly taxCategory?: string;
}

/** Complete trial balance payload for export. */
export interface ExportTrialBalance {
  readonly asOf: string | null;
  readonly rows: readonly ExportTrialBalanceRow[];
  readonly totalDebitCents: bigint;
  readonly totalCreditCents: bigint;
  readonly balanced: boolean;
}

/** Entity metadata included in the TaxSummaryJson handoff contract. */
export interface TaxSummaryEntity {
  readonly name: string;
  readonly entityType?: string;
  readonly einLast4?: string;
  readonly accountingMethod?: 'cash' | 'accrual';
}

/** Input payload for building a deterministic TaxSummaryJson handoff document. */
export interface TaxSummaryInput {
  readonly entity: TaxSummaryEntity;
  readonly taxYear: number;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly currency?: string;
  readonly trialBalance: ExportTrialBalance;
  readonly adjustingEntries: readonly ExportJournalEntry[];
  readonly categoryMap?: Readonly<Record<string, string>>;
}

/** Individual account line inside a TaxSummaryJson category rollup. */
export interface TaxSummaryAccountLine {
  readonly accountNumber: string;
  readonly accountName: string;
  readonly accountClass: AccountClass;
  readonly normalSide: NormalSide;
  readonly debitCents: string;
  readonly creditCents: string;
  readonly netBalanceCents: string;
  readonly netBalance: string;
}

/** Account rollup grouped by tax-line category in TaxSummaryJson. */
export interface TaxCategoryRollup {
  readonly category: string;
  readonly accountClass: AccountClass;
  readonly debitCents: string;
  readonly creditCents: string;
  readonly netBalanceCents: string;
  readonly netBalance: string;
  readonly accounts: readonly TaxSummaryAccountLine[];
}

/** Summary line for one adjusting journal entry in TaxSummaryJson. */
export interface TaxSummaryAjeItem {
  readonly entryNo: string;
  readonly date: string;
  readonly memo: string;
  readonly debitCents: string;
  readonly creditCents: string;
  readonly lineCount: number;
}

/** Aggregate totals block inside TaxSummaryJson. */
export interface TaxSummaryTotals {
  readonly totalDebitCents: string;
  readonly totalCreditCents: string;
  readonly totalAssetsCents: string;
  readonly totalLiabilitiesCents: string;
  readonly totalEquityCents: string;
  readonly totalRevenueCents: string;
  readonly totalExpenseCents: string;
  readonly netIncomeCents: string;
  readonly netIncome: string;
}

/** Deterministic integrity seal over the canonical TaxSummaryJson payload. */
export interface TaxSummaryIntegrity {
  readonly algorithm: 'sha256';
  readonly canonicalization: 'rfc8785';
  readonly sha256: string;
}

/** Standardized, versioned JSON handoff contract for downstream tax software exporters. */
export interface TaxSummaryJson {
  readonly schemaVersion: typeof TAX_SUMMARY_SCHEMA_VERSION;
  readonly entity: TaxSummaryEntity;
  readonly taxYear: number;
  readonly period: {
    readonly startDate: string;
    readonly endDate: string;
  };
  readonly currency: string;
  readonly balanced: boolean;
  readonly totals: TaxSummaryTotals;
  readonly rollups: readonly TaxCategoryRollup[];
  readonly ajeSummary: {
    readonly count: number;
    readonly totalDebitCents: string;
    readonly totalCreditCents: string;
    readonly entries: readonly TaxSummaryAjeItem[];
  };
  readonly integrity: TaxSummaryIntegrity;
}

/** Input dataset passed to the unified bookkeeping export dispatcher. */
export interface ExportDataset {
  readonly accounts?: readonly ExportAccount[];
  readonly entries?: readonly ExportJournalEntry[];
  readonly trialBalance?: ExportTrialBalance;
  readonly taxSummary?: TaxSummaryInput;
}

/** Unified request to export bookkeeping data in a chosen format and document type. */
export interface ExportRequest {
  readonly format: ExportFormat;
  readonly type: ExportDocumentType;
  readonly dataset: ExportDataset;
  readonly maxImbalanceCents?: bigint;
}

/** Rendered bookkeeping export payload with tie-out metadata. */
export interface ExportOutput {
  readonly format: ExportFormat;
  readonly type: ExportDocumentType;
  readonly mimeType: string;
  readonly extension: string;
  readonly content: string;
  readonly recordCount: number;
  readonly balanced: boolean;
  readonly totalDebitCents: bigint;
  readonly totalCreditCents: bigint;
}
