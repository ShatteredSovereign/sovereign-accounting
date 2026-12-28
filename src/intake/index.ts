/**
 * Public API of intake: take files into a set of books, and the bank CSV reader on its own.
 * Zero runtime dependencies, like the core. OCR and PDF text extraction arrive in a later phase.
 */
export { intake, EXTRACTOR_ID, CARD_PDF_EXTRACTOR_ID, MAX_INTAKE_BYTES, MAX_INTAKE_FILES, SUPPORTED, type DocKind, type IntakeItem, type IntakeOptions } from './intake.ts';
export { parseBankCsv, MAX_CSV_BYTES, MAX_CSV_ROWS, type BankRow, type BankStatement, type ParseOptions, type RowNote } from './bank-csv/parse.ts';
export { parseBankAmount } from './bank-csv/amount.ts';
export { parseBankDate, inferDateOrder, DATE_ORDERS, type DateOrder } from './bank-csv/dates.ts';
export { PROFILES, PROFILE_IDS, type Profile, type AmountRule } from './bank-csv/profiles.ts';
export type { BankChecks, BalanceCheck } from './bank-csv/checks.ts';
export { readCsv, toCsv, csvCell, looksLikeFormula, decodeText, type CsvRecord } from '../core/csv.ts';
export {
  MAX_OFX_BYTES,
  MAX_OFX_TRANSACTIONS,
  parseOfxStatement,
  type OfxStatement,
  type OfxTransaction,
} from './ofx.ts';
export {
  DEFAULT_MAX_PDF_BYTES,
  DEFAULT_MAX_PDF_PAGES,
  assertPdfMagicBytes,
  extractPdfForIntake,
  loadOptionalPdfExtractor,
  type PdfExtractedPage,
  type PdfExtractionResult,
  type PdfExtractorHook,
  type PdfIntakeOptions,
} from './pdf-extract.ts';
export {
  parseCardStatementText,
  detectCardStatementProfile,
  looksLikeCardStatement,
  cardTransactionId,
  cardContentHash,
  findStatementClosingDate,
  type CardStatement,
  type CardStatementRow,
  type CardStatementProfile,
} from './card-statement.ts';
export { readCardPdfStatement, type CardPdfRead } from './card-pdf.ts';
export {
  parseCardSignOption,
  detectCardSignConvention,
  type CardSignOption,
  type ResolvedCardSign,
} from './card-sign.ts';
export { stitchFragmentedCardText } from './card-statement.ts';
export { splitRowsByTaxYear, taxYearSplitNotes, type TaxYearSplit, type PriorYearCutoffItem } from './tax-year-split.ts';
export { seenStatementIds, dedupeStatementRows } from './cross-file-dedupe.ts';
export {
  ingestUniversalFile,
  type UniversalIngestOptions,
} from './universal.ts';
export {
  INTAKE_TRAY_SCHEMA_VERSION,
  MAX_INTAKE_TEXT_BYTES,
  isIntakeFilingSource,
  loadIntakeTrayState,
  listPermittedIntakeClients,
  listPermittedIntakeItems,
  fileIntakeDocument,
  type IntakeFilingSource,
  type IntakeSanitizeFindingSummary,
  type IntakeTrayItem,
  type IntakeTrayState,
  type FileIntakeDocumentInput,
  type FileIntakeDocumentResult,
  type IntakeClientDescriptor,
} from './tray.ts';
export {
  CLIENT_DROP_VAULT_SCHEMA,
  hashDropToken,
  equalTokenHash,
  assertSafeDropFilename,
  resolveDropEncryptionKey,
  encryptDropBytes,
  decryptDropBytes,
  type EncryptedDropPayload,
} from './client-drop-crypto.ts';
export {
  CLIENT_DROP_TOKENS_SCHEMA,
  MAX_CLIENT_DROP_BYTES,
  loadClientDropTokens,
  loadClientDropVault,
  listPermittedDropTokens,
  createClientDropToken,
  revokeClientDropToken,
  submitClientDrop,
  decryptClientDropPayload,
  type ClientDropTokenRecord,
  type ClientDropTokenStore,
  type ClientDropVaultRecord,
  type ClientDropVaultStore,
  type CreateClientDropTokenInput,
  type CreateClientDropTokenResult,
  type SubmitClientDropInput,
  type SubmitClientDropResult,
} from './client-drop.ts';
