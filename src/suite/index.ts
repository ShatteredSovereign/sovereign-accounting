/**
 * Public API for sovereign-accounting/suite: unified zero-dependency integration layer
 * connecting all 8 sibling Sovereign packages (file-intake, pdf-extract, pdf-to-xlsx,
 * ooxml-text-extract, legacy-office-extract, model-router, rag, and tax-export).
 */
export {
  computeSuiteReviewTier,
  type PdfStatementParseResult,
  type PdfStatementRow,
  type SuiteBankTransaction,
  type SuiteDocumentKind,
  type SuiteExtractedTable,
  type SuiteIntakeRoute,
  type SuitePackageStatus,
  type SuiteReviewFlag,
  type SuiteReviewSeverity,
  type SuiteReviewTier,
  type SuiteSniffResult,
  type UniversalExtractionResult,
} from './types.ts';
export {
  SOVEREIGN_SUITE_PACKAGES,
  probeSuiteStatus,
  tryLoadSiblingModule,
} from './delegation.ts';
export {
  DEFAULT_MAX_INTAKE_BYTES,
  assertSafeFilename,
  sniffFileBuffer,
  type SniffFileOptions,
} from './file-intake.ts';
export {
  extractBuiltInPdfText,
  extractPdfWithSuite,
  parseCurrencyCents,
  parsePdfBankStatement,
} from './pdf-statement.ts';
export {
  extractOoxmlWithSuite,
  type OoxmlExtractionResult,
} from './ooxml-extract.ts';
export {
  assertValidOle2Header,
  extractLegacyOfficeWithSuite,
  type LegacyOfficeExtractionResult,
} from './legacy-office.ts';
export {
  DEFAULT_LOCAL_PROFILES,
  selectModelRoute,
  type SuiteModelCapability,
  type SuiteModelProfile,
  type SuiteModelTier,
  type SuiteProviderKind,
  type SuiteRouteDecision,
  type SuiteRouteRequest,
} from './model-router.ts';
export {
  ClientBinderIndex,
  buildBooksBinderIndex,
  tokenizeBinderText,
  type BinderDocumentInput,
  type BinderSearchHit,
} from './binder-rag.ts';
export {
  buildTaxExportBridge,
  type Form8949ManifestSummary,
  type ScheduleCSummaryLine,
  type TaxExportBridgeOptions,
  type TaxExportBridgeResult,
} from './tax-export-bridge.ts';
export {
  ingestUniversalFile,
  type UniversalIngestOptions,
} from '../intake/universal.ts';
export * from './byok/index.ts';
