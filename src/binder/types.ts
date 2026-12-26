/**
 * One-Click Engagement Binder Export types: multi-tab XLSX, print-ready indexed HTML binder,
 * cleanly named individual report CSVs, and deterministic SHA-256 manifest.
 */
import type { Books } from '../core/books.ts';
import type { BalanceSheet, IncomeStatement } from '../core/financial-statements.ts';
import type { LedgerAccount, TrialBalance } from '../core/reports.ts';

/** Schema version for engagement binder manifests. */
export const BINDER_MANIFEST_SCHEMA = 'sovereign.binder-manifest.v1' as const;

/** Supported one-click engagement binder presets. */
export type BinderPresetId =
  | 'monthly_close'
  | 'year_end_review'
  | 'tax_workpaper_pack'
  | 'custom_group';

/** Metadata describing one binder preset. */
export interface BinderPresetInfo {
  readonly id: BinderPresetId;
  readonly label: string;
  readonly description: string;
  readonly includedReports: readonly string[];
}

/** Input options for running a one-click engagement binder export. */
export interface BinderExportInput {
  readonly books: Books;
  readonly clientId: string;
  readonly clientName: string;
  readonly periodLabel: string;
  readonly outDir: string;
  readonly preset: BinderPresetId;
  readonly basis?: 'accrual' | 'cash';
  readonly customGroupName?: string;
  readonly signOffLedgerPath?: string;
  readonly asOf?: string;
  readonly exportedAt?: string;
}

/** Preparer/reviewer Ed25519 sign-off status stamp shown in the binder. */
export interface BinderSignOffStamp {
  readonly milestone: string;
  readonly signed: boolean;
  readonly signerName: string;
  readonly signedAt: string;
  readonly keyId: string;
}

/** One generated file recorded in the binder manifest with SHA-256 hash. */
export interface BinderFileEntry {
  readonly relativePath: string;
  readonly kind: 'xlsx' | 'html' | 'csv';
  readonly bytes: number;
  readonly sha256: string;
}

/** Deterministic manifest written alongside every exported engagement binder. */
export interface BinderExportManifest {
  readonly schemaVersion: typeof BINDER_MANIFEST_SCHEMA;
  readonly clientId: string;
  readonly clientName: string;
  readonly periodLabel: string;
  readonly preset: BinderPresetId;
  readonly presetLabel: string;
  readonly basis: 'accrual' | 'cash';
  readonly exportedAt: string;
  readonly balanced: boolean;
  readonly totalDebitCents: string;
  readonly totalCreditCents: string;
  readonly netIncomeCents: string;
  readonly signOffStamps: readonly BinderSignOffStamp[];
  readonly files: readonly BinderFileEntry[];
}

/** Returned paths and manifest from exportEngagementBinder. */
export interface BinderExportResult {
  readonly outDir: string;
  readonly workbookPath: string;
  readonly htmlBinderPath: string;
  readonly manifestPath: string;
  readonly csvPaths: readonly string[];
  readonly manifest: BinderExportManifest;
}

/** Pre-computed snapshot of financial statements used across XLSX, HTML, and CSV builders. */
export interface BinderReportBundle {
  readonly clientId: string;
  readonly clientName: string;
  readonly periodLabel: string;
  readonly preset: BinderPresetId;
  readonly presetLabel: string;
  readonly basis: 'accrual' | 'cash';
  readonly exportedAt: string;
  readonly tb: TrialBalance;
  readonly bs: BalanceSheet;
  readonly pnl: IncomeStatement;
  readonly gl: readonly LedgerAccount[];
  readonly signOffStamps: readonly BinderSignOffStamp[];
}
