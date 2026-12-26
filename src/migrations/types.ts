/**
 * Domain types for Zero-Re-Key Migration Importers
 * (QuickBooks Desktop IIF, QuickBooks Online CSV, Xero CSV, Wave CSV, Generic Trial Balance CSV).
 * All monetary amounts are exact bigint cents (FM-023).
 */
import type { AccountClass } from '../core/events.ts';

/** Supported external accounting export formats. */
export type MigrationSource = 'qbo-iif' | 'qbo-csv' | 'xero-csv' | 'wave-csv' | 'trial-balance';

/** One account extracted from an external export. */
export interface MigrationAccount {
  readonly code: string;
  readonly name: string;
  readonly sourceType: string;
  readonly suggestedClass: AccountClass;
}

/** One signed ledger split inside an imported transaction. */
export interface MigrationSplit {
  readonly accountName: string;
  readonly accountCode: string;
  readonly amountCents: bigint;
  readonly memo: string;
}

/** One balanced multi-split transaction extracted from an external export. */
export interface MigrationTransaction {
  readonly externalRef: string;
  readonly date: string;
  readonly memo: string;
  readonly splits: readonly MigrationSplit[];
}

/** Result of deterministic, zero-LLM parsing of an external export. */
export interface ParsedMigration {
  readonly source: MigrationSource;
  readonly accounts: readonly MigrationAccount[];
  readonly transactions: readonly MigrationTransaction[];
  readonly warnings: readonly string[];
  readonly sanitizedFieldCount: number;
}

/** Mapped existing account in preview report. */
export interface PreviewMappedAccount {
  readonly sourceName: string;
  readonly targetNumber: string;
  readonly targetName: string;
  readonly accountClass: AccountClass;
}

/** Unmapped account with deterministic suggested class and code. */
export interface PreviewUnmappedAccount {
  readonly sourceName: string;
  readonly suggestedCode: string;
  readonly suggestedClass: AccountClass;
  readonly sourceType: string;
}

/** Dry-run preview report before committing any entries. */
export interface MigrationPreviewReport {
  readonly source: MigrationSource;
  readonly mappedAccounts: readonly PreviewMappedAccount[];
  readonly unmappedAccounts: readonly PreviewUnmappedAccount[];
  readonly transactionCount: number;
  readonly totalDebitsCents: bigint;
  readonly totalCreditsCents: bigint;
  readonly balanced: boolean;
  readonly warnings: readonly string[];
  readonly sanitizedFieldCount: number;
}

/** Post-commit idempotent migration report with trial-balance verification. */
export interface MigrationCommitReport {
  readonly source: MigrationSource;
  readonly accountsCreated: number;
  readonly importedCount: number;
  readonly skippedDuplicateCount: number;
  readonly entryNumbers: readonly number[];
  readonly trialBalanceVerified: boolean;
  readonly trialBalanceDebitsCents: bigint;
  readonly trialBalanceCreditsCents: bigint;
  readonly sanitizedFieldCount: number;
}
