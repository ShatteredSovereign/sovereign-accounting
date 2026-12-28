/**
 * Universal drop-anything file intake dispatcher combining sovereign-file-intake,
 * bank CSV/OFX parsers, PDF statement extractor, OOXML extractor, and legacy OLE2 extractor.
 * Every extracted payload passes through the deterministic zero-LLM sanitizer (FM-019).
 */
import { fail } from '../core/errors.ts';
import { scanUntrustedDocument, scanUntrustedText } from '../security/binary-sanitize.ts';
import { extractLegacyOfficeWithSuite } from '../suite/legacy-office.ts';
import { sniffFileBuffer, type SniffFileOptions } from '../suite/file-intake.ts';
import { extractOoxmlWithSuite } from '../suite/ooxml-extract.ts';
import { extractPdfWithSuite } from '../suite/pdf-statement.ts';
import {
  computeSuiteReviewTier,
  type SuiteBankTransaction,
  type SuiteReviewFlag,
  type SuiteSniffResult,
  type UniversalExtractionResult,
} from '../suite/types.ts';
import { parseBankCsv } from './bank-csv/parse.ts';
import { parseOfxStatement } from './ofx.ts';

/** Re-export so UI import routers can propose bank rows without an extra local import. */
export { proposeBankImportRows, type BankImportProposeResult } from './bank-import-propose.ts';

/** Options for ingestUniversalFile. */
export interface UniversalIngestOptions extends SniffFileOptions {
  readonly bankAccountName?: string;
}

function ingestCsv(bytes: Uint8Array, sniff: SuiteSniffResult): UniversalExtractionResult {
  const raw = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  const scanned = scanUntrustedText(raw);
  const parsed = parseBankCsv(new TextEncoder().encode(scanned.cleanText));
  const txs: SuiteBankTransaction[] = parsed.realization ? [] : parsed.rows.map((r) => ({
    date: r.date,
    description: r.description,
    amountCents: r.amountCents,
  }));
  const flags: SuiteReviewFlag[] = [...sniff.flags];
  const score = flags.length === 0 ? 100 : 88;
  return {
    kind: 'csv',
    sniff,
    extractorId: 'built-in-bank-csv',
    delegated: false,
    text: raw,
    sanitizedText: scanned.cleanText,
    fidelityScore: score,
    reviewTier: computeSuiteReviewTier(score, flags),
    reviewFlags: flags,
    sanitizerFindings: scanned.findings,
    flagged: scanned.flagged,
    tables: [],
    bankTransactions: txs,
    pdfStatement: null,
  };
}

function ingestOfx(bytes: Uint8Array, sniff: SuiteSniffResult): UniversalExtractionResult {
  const raw = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  const scanned = scanUntrustedText(raw);
  const parsed = parseOfxStatement(scanned.cleanText);
  const txs: SuiteBankTransaction[] = parsed.transactions.map((t) => ({
    date: t.date,
    description: t.name || t.memo || 'OFX Transaction',
    amountCents: t.amountCents,
    externalId: t.fitId,
  }));
  const flags: SuiteReviewFlag[] = [...sniff.flags];
  const score = flags.length === 0 ? 100 : 88;
  return {
    kind: 'ofx',
    sniff,
    extractorId: 'built-in-ofx',
    delegated: false,
    text: raw,
    sanitizedText: scanned.cleanText,
    fidelityScore: score,
    reviewTier: computeSuiteReviewTier(score, flags),
    reviewFlags: flags,
    sanitizerFindings: scanned.findings,
    flagged: scanned.flagged,
    tables: [],
    bankTransactions: txs,
    pdfStatement: null,
  };
}

async function ingestPdf(
  bytes: Uint8Array,
  sniff: SuiteSniffResult,
  options: UniversalIngestOptions,
): Promise<UniversalExtractionResult> {
  const res = await extractPdfWithSuite(bytes, options.maxBytes);
  const flags: SuiteReviewFlag[] = [...sniff.flags, ...res.statement.reviewFlags];
  const score = res.statement.balanced ? 95 : flags.some((f) => f.severity === 'high') ? 60 : 85;
  const txs: SuiteBankTransaction[] = res.statement.rows.map((r) => ({
    date: r.date,
    description: r.description,
    amountCents: r.amountCents,
  }));
  return {
    kind: 'pdf',
    sniff,
    extractorId: res.extractorId,
    delegated: res.delegated,
    text: res.rawText,
    sanitizedText: res.sanitizedText,
    fidelityScore: score,
    reviewTier: computeSuiteReviewTier(score, flags),
    reviewFlags: flags,
    sanitizerFindings: res.findings,
    flagged: res.flagged,
    tables: [],
    bankTransactions: txs,
    pdfStatement: res.statement,
  };
}

async function ingestOoxml(
  bytes: Uint8Array,
  sniff: SuiteSniffResult,
  kind: 'docx' | 'xlsx' | 'pptx',
  options: UniversalIngestOptions,
): Promise<UniversalExtractionResult> {
  const res = await extractOoxmlWithSuite(bytes, kind, options.zipLimits);
  const flags = [...sniff.flags, ...res.reviewFlags];
  return {
    kind,
    sniff,
    extractorId: res.extractorId,
    delegated: res.delegated,
    text: res.rawText,
    sanitizedText: res.sanitizedText,
    fidelityScore: res.fidelityScore,
    reviewTier: computeSuiteReviewTier(res.fidelityScore, flags),
    reviewFlags: flags,
    sanitizerFindings: res.sanitizerFindings,
    flagged: res.flagged,
    tables: res.tables,
    bankTransactions: [],
    pdfStatement: null,
  };
}

async function ingestLegacy(
  bytes: Uint8Array,
  sniff: SuiteSniffResult,
  kind: 'doc' | 'xls' | 'ppt',
): Promise<UniversalExtractionResult> {
  const res = await extractLegacyOfficeWithSuite(bytes, kind);
  const flags = [...sniff.flags, ...res.reviewFlags];
  return {
    kind,
    sniff,
    extractorId: res.extractorId,
    delegated: res.delegated,
    text: res.rawText,
    sanitizedText: res.sanitizedText,
    fidelityScore: res.fidelityScore,
    reviewTier: computeSuiteReviewTier(res.fidelityScore, flags),
    reviewFlags: flags,
    sanitizerFindings: res.sanitizerFindings,
    flagged: res.flagged,
    tables: [],
    bankTransactions: [],
    pdfStatement: null,
  };
}

function ingestPlainText(bytes: Uint8Array, sniff: SuiteSniffResult): UniversalExtractionResult {
  const scanned = scanUntrustedDocument({ bytes, filename: sniff.filename });
  const raw = scanned.cleanText;
  const score = sniff.flags.length === 0 ? 95 : 80;
  return {
    kind: sniff.kind,
    sniff,
    extractorId: 'built-in-text',
    delegated: false,
    text: raw,
    sanitizedText: scanned.cleanText,
    fidelityScore: score,
    reviewTier: computeSuiteReviewTier(score, sniff.flags),
    reviewFlags: sniff.flags,
    sanitizerFindings: scanned.findings,
    flagged: scanned.flagged,
    tables: [],
    bankTransactions: [],
    pdfStatement: null,
  };
}

/**
 * Universally ingests any supported accounting file (.csv, .ofx, .qfx, .qbo, .pdf,
 * .docx, .xlsx, .pptx, .doc, .xls, .ppt, .txt) with magic-byte sniffing, polyglot/executable
 * rejection, fidelity scoring, and zero-LLM prompt-injection sanitization.
 */
type KindHandler = (
  bytes: Uint8Array,
  sniff: SuiteSniffResult,
  options: UniversalIngestOptions,
) => Promise<UniversalExtractionResult> | UniversalExtractionResult;

const KIND_HANDLERS = new Map<string, KindHandler>([
  ['csv', (b, s) => ingestCsv(b, s)],
  ['ofx', (b, s) => ingestOfx(b, s)],
  ['pdf', (b, s, o) => ingestPdf(b, s, o)],
  ['docx', (b, s, o) => ingestOoxml(b, s, 'docx', o)],
  ['xlsx', (b, s, o) => ingestOoxml(b, s, 'xlsx', o)],
  ['pptx', (b, s, o) => ingestOoxml(b, s, 'pptx', o)],
  ['doc', (b, s) => ingestLegacy(b, s, 'doc')],
  ['xls', (b, s) => ingestLegacy(b, s, 'xls')],
  ['ppt', (b, s) => ingestLegacy(b, s, 'ppt')],
]);

/**
 * Universally ingests any supported accounting file (.csv, .ofx, .qfx, .qbo, .pdf,
 * .docx, .xlsx, .pptx, .doc, .xls, .ppt, .txt) with magic-byte sniffing, polyglot/executable
 * rejection, fidelity scoring, and zero-LLM prompt-injection sanitization.
 */
export async function ingestUniversalFile(
  bytes: Uint8Array,
  filename: string,
  options: UniversalIngestOptions = {},
): Promise<UniversalExtractionResult> {
  const sniff = sniffFileBuffer(bytes, filename, options);
  if (sniff.executableDisguised || sniff.route === 'reject') {
    fail('NOT_ALLOWED', `rejected disguised executable or unsafe file "${sniff.filename}"`);
  }
  const handler = KIND_HANDLERS.get(sniff.kind);
  return handler !== undefined ? handler(bytes, sniff, options) : ingestPlainText(bytes, sniff);
}
