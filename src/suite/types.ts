/**
 * Shared contracts for the Sovereign open-source suite integration layer.
 * Unifies sovereign-file-intake, sovereign-pdf-extract, sovereign-pdf-to-xlsx,
 * sovereign-ooxml-text-extract, sovereign-legacy-office-extract,
 * sovereign-model-router, sovereign-rag, and sovereign-tax-export.
 */
import type { SanitizeFinding } from '../security/sanitizer.ts';

/** Canonical document kinds supported by universal drop-anything intake. */
export type SuiteDocumentKind =
  | 'csv'
  | 'ofx'
  | 'pdf'
  | 'docx'
  | 'xlsx'
  | 'pptx'
  | 'doc'
  | 'xls'
  | 'ppt'
  | 'text'
  | 'unknown';

/** High-level routing bucket matching sovereign-file-intake. */
export type SuiteIntakeRoute =
  | 'bank-feed'
  | 'pdf'
  | 'ooxml'
  | 'legacy-office'
  | 'text'
  | 'reject'
  | 'unknown';

/** Overall triage tier matching sovereign-ooxml-text-extract and sovereign-pdf-extract. */
export type SuiteReviewTier = 'clean' | 'review_recommended' | 'review_required';

/** Severity of an individual deterministic review flag. */
export type SuiteReviewSeverity = 'info' | 'warn' | 'high';

/** One deterministic review flag raised during intake or extraction. */
export interface SuiteReviewFlag {
  readonly code: string;
  readonly severity: SuiteReviewSeverity;
  readonly message: string;
  readonly location?: string;
}

/** Magic-byte sniff and container inspection decision. */
export interface SuiteSniffResult {
  readonly kind: SuiteDocumentKind;
  readonly route: SuiteIntakeRoute;
  readonly mime: string;
  readonly filename: string;
  readonly extension: string;
  readonly extensionMismatch: boolean;
  readonly polyglot: boolean;
  readonly executableDisguised: boolean;
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly flags: readonly SuiteReviewFlag[];
}

/** Normalized bank transaction extracted from CSV, OFX/QFX/QBO, or PDF bank statements. */
export interface SuiteBankTransaction {
  readonly date: string;
  readonly description: string;
  readonly amountCents: bigint;
  readonly externalId?: string;
}

/** Extracted tabular data from a worksheet, document table, or statement. */
export interface SuiteExtractedTable {
  readonly name: string;
  readonly rows: readonly (readonly string[])[];
}

/** One parsed transaction row from a PDF bank statement. */
export interface PdfStatementRow {
  readonly lineNumber: number;
  readonly date: string;
  readonly description: string;
  readonly amountCents: bigint;
  readonly runningBalanceCents: bigint | null;
}

/** Deterministic math-checked PDF bank statement extraction result. */
export interface PdfStatementParseResult {
  readonly rows: readonly PdfStatementRow[];
  readonly openingBalanceCents: bigint | null;
  readonly closingBalanceCents: bigint | null;
  readonly computedClosingCents: bigint | null;
  readonly balanced: boolean;
  readonly discrepancyCents: bigint;
  readonly reviewFlags: readonly SuiteReviewFlag[];
}

/** Uniform output returned by universal drop-anything file ingestion. */
export interface UniversalExtractionResult {
  readonly kind: SuiteDocumentKind;
  readonly sniff: SuiteSniffResult;
  readonly extractorId: string;
  readonly delegated: boolean;
  readonly text: string;
  readonly sanitizedText: string;
  readonly fidelityScore: number;
  readonly reviewTier: SuiteReviewTier;
  readonly reviewFlags: readonly SuiteReviewFlag[];
  readonly sanitizerFindings: readonly SanitizeFinding[];
  readonly flagged: boolean;
  readonly tables: readonly SuiteExtractedTable[];
  readonly bankTransactions: readonly SuiteBankTransaction[];
  readonly pdfStatement: PdfStatementParseResult | null;
}

/** Live runtime status of one sibling Sovereign suite integration. */
export interface SuitePackageStatus {
  readonly name: string;
  readonly role: string;
  readonly builtIn: true;
  readonly externalInstalled: boolean;
  readonly mode: 'delegated' | 'built-in';
}

/** Computes review tier from a 0-100 fidelity score and flag severities. */
const TIER_REQUIRED_BELOW = 70;
const TIER_RECOMMENDED_BELOW = 90;

/** Computes review tier from a 0-100 fidelity score and flag severities. */
export function computeSuiteReviewTier(
  fidelityScore: number,
  flags: readonly SuiteReviewFlag[],
): SuiteReviewTier {
  if (fidelityScore < TIER_REQUIRED_BELOW || flags.some((f) => f.severity === 'high')) {
    return 'review_required';
  }
  if (fidelityScore < TIER_RECOMMENDED_BELOW || flags.some((f) => f.severity === 'warn')) {
    return 'review_recommended';
  }
  return 'clean';
}
