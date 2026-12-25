/**
 * Universal file magic-byte sniffer and container router honoring sovereign-file-intake.
 * Enforces FM-008 (path traversal), FM-009 (zip-bomb via readZip),
 * FM-026 (Map-based lookup), FM-027 (offset-0 rival magic before windowed PDF scan),
 * and FM-029 (finite positive byte limits).
 */
import { fail } from '../core/errors.ts';
import { sha256, toHex } from '../core/hash.ts';
import { DEFAULT_ZIP_LIMITS, readZip, type ZipReadLimits } from '../xlsx/zip.ts';
import type {
  SuiteDocumentKind,
  SuiteIntakeRoute,
  SuiteReviewFlag,
  SuiteSniffResult,
} from './types.ts';

/** Default maximum file size accepted by universal intake (25 MiB). */
export const DEFAULT_MAX_INTAKE_BYTES = 25 * 1024 * 1024;
const PDF_SCAN_WINDOW = 1024;
const TEXT_SNIFF_BYTES = 4096;

/** Options for sniffFileBuffer. */
export interface SniffFileOptions {
  readonly maxBytes?: number;
  readonly zipLimits?: ZipReadLimits;
}

const MIME_BY_KIND = new Map<SuiteDocumentKind, string>([
  ['csv', 'text/csv'],
  ['ofx', 'application/x-ofx'],
  ['pdf', 'application/pdf'],
  ['docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ['xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ['pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
  ['doc', 'application/msword'],
  ['xls', 'application/vnd.ms-excel'],
  ['ppt', 'application/vnd.ms-powerpoint'],
  ['text', 'text/plain'],
  ['unknown', 'application/octet-stream'],
]);

const ROUTE_BY_KIND = new Map<SuiteDocumentKind, SuiteIntakeRoute>([
  ['csv', 'bank-feed'],
  ['ofx', 'bank-feed'],
  ['pdf', 'pdf'],
  ['docx', 'ooxml'],
  ['xlsx', 'ooxml'],
  ['pptx', 'ooxml'],
  ['doc', 'legacy-office'],
  ['xls', 'legacy-office'],
  ['ppt', 'legacy-office'],
  ['text', 'text'],
  ['unknown', 'unknown'],
]);

const EXT_TO_KIND = new Map<string, SuiteDocumentKind>([
  ['.csv', 'csv'],
  ['.ofx', 'ofx'],
  ['.qfx', 'ofx'],
  ['.qbo', 'ofx'],
  ['.pdf', 'pdf'],
  ['.docx', 'docx'],
  ['.xlsx', 'xlsx'],
  ['.pptx', 'pptx'],
  ['.doc', 'doc'],
  ['.xls', 'xls'],
  ['.ppt', 'ppt'],
  ['.txt', 'text'],
]);

const EXEC_MAGICS: readonly (readonly [string, readonly number[]])[] = [
  ['PE', [0x4d, 0x5a]],
  ['ELF', [0x7f, 0x45, 0x4c, 0x46]],
  ['MACHO-32', [0xfe, 0xed, 0xfa, 0xce]],
  ['MACHO-64', [0xfe, 0xed, 0xfa, 0xcf]],
  ['MACHO-LE', [0xcf, 0xfa, 0xed, 0xfe]],
];

const RIVAL_IMAGE_MAGICS: readonly (readonly [string, readonly number[]])[] = [
  ['PNG', [0x89, 0x50, 0x4e, 0x47]],
  ['JPEG', [0xff, 0xd8, 0xff]],
  ['GIF', [0x47, 0x49, 0x46, 0x38]],
  ['TIFF-LE', [0x49, 0x49, 0x2a, 0x00]],
  ['TIFF-BE', [0x4d, 0x4d, 0x00, 0x2a]],
];

const ZIP_MAGIC: readonly number[] = [0x50, 0x4b, 0x03, 0x04];
const OLE2_MAGIC: readonly number[] = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

function hasPrefix(buf: Uint8Array, prefix: readonly number[]): boolean {
  if (buf.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i += 1) {
    if (buf[i] !== prefix[i]) return false;
  }
  return true;
}

/** Rejects path traversal segments, null bytes, or drive-letter escapes in untrusted filenames (FM-008). */
export function assertSafeFilename(filename: string): string {
  const trimmed = filename.trim();
  if (trimmed === '' || trimmed.includes(String.fromCharCode(0))) {
    fail('INVALID_INPUT', 'filename must be non-empty and free of null bytes');
  }
  const normalized = trimmed.replaceAll('\\', '/');
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) {
    fail('INVALID_INPUT', `unsafe absolute filename rejected: "${filename}"`);
  }
  const parts = normalized.split('/');
  if (parts.some((p) => p === '..' || p === '.')) {
    fail('INVALID_INPUT', `path traversal segment rejected in filename: "${filename}"`);
  }
  return parts[parts.length - 1] ?? trimmed;
}

function extractExtension(filename: string): string {
  const dot = filename.lastIndexOf('.');
  if (dot <= 0) return '';
  return filename.slice(dot).toLowerCase();
}

function detectZipKind(bytes: Uint8Array, limits: ZipReadLimits): SuiteDocumentKind {
  const entries = readZip(bytes, limits);
  if (entries.has('word/document.xml')) return 'docx';
  if (entries.has('xl/workbook.xml')) return 'xlsx';
  if (entries.has('ppt/presentation.xml')) return 'pptx';
  return 'unknown';
}

function detectOle2Kind(bytes: Uint8Array, ext: string): SuiteDocumentKind {
  const utf16 = new TextDecoder('utf-16le', { fatal: false }).decode(bytes);
  if (utf16.includes('WordDocument')) return 'doc';
  if (utf16.includes('Workbook') || utf16.includes('Book')) return 'xls';
  if (utf16.includes('PowerPoint Document')) return 'ppt';
  if (ext === '.doc' || ext === '.xls' || ext === '.ppt') {
    return ext.slice(1) as SuiteDocumentKind;
  }
  return 'doc';
}

function detectTextKind(bytes: Uint8Array, ext: string): SuiteDocumentKind {
  const sample = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, TEXT_SNIFF_BYTES));
  if (sample.includes('OFXHEADER') || /<OFX[>\s]/i.test(sample)) return 'ofx';
  const lines = sample.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (ext === '.csv' || (lines.length >= 2 && (lines[0]?.includes(',') ?? false))) return 'csv';
  return 'text';
}

function detectExecutable(bytes: Uint8Array): string | null {
  for (const [name, sig] of EXEC_MAGICS) {
    if (hasPrefix(bytes, sig)) return name;
  }
  return null;
}

function detectRivalImage(bytes: Uint8Array): string | null {
  for (const [name, sig] of RIVAL_IMAGE_MAGICS) {
    if (hasPrefix(bytes, sig)) return name;
  }
  return null;
}

function detectBufferKind(
  bytes: Uint8Array,
  ext: string,
  limits: ZipReadLimits,
): { kind: SuiteDocumentKind; polyglot: boolean; flags: SuiteReviewFlag[] } {
  const flags: SuiteReviewFlag[] = [];
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, PDF_SCAN_WINDOW));
  const rival = detectRivalImage(bytes);
  if (rival !== null) {
    const polyglot = head.includes('%PDF-');
    if (polyglot) {
      flags.push({ code: 'polyglot_suspected', severity: 'high', message: `${rival} header hides %PDF- payload` });
    }
    return { kind: 'unknown', polyglot, flags };
  }
  if (hasPrefix(bytes, ZIP_MAGIC)) {
    return { kind: detectZipKind(bytes, limits), polyglot: head.includes('%PDF-'), flags };
  }
  if (hasPrefix(bytes, OLE2_MAGIC)) {
    return { kind: detectOle2Kind(bytes, ext), polyglot: false, flags };
  }
  const pdfIdx = head.indexOf('%PDF-');
  if (pdfIdx >= 0) {
    const polyglot = pdfIdx > 0;
    if (polyglot) {
      flags.push({ code: 'polyglot_suspected', severity: 'high', message: `%PDF- header offset at byte ${pdfIdx}` });
    }
    return { kind: 'pdf', polyglot, flags };
  }
  return { kind: detectTextKind(bytes, ext), polyglot: false, flags };
}

/**
 * Sniffs magic bytes, validates finite byte caps, rejects disguised executables and path
 * traversal, and detects extension mismatches and polyglots.
 */
function assertValidSniffSize(bytes: Uint8Array, maxBytes: number): void {
  if (!Number.isFinite(maxBytes) || maxBytes < 1) {
    fail('INVALID_INPUT', 'maxBytes must be a finite positive integer');
  }
  if (bytes.byteLength === 0) fail('INVALID_INPUT', 'uploaded file is empty');
  if (bytes.byteLength > maxBytes) {
    fail('INVALID_INPUT', `file size ${bytes.byteLength} exceeds limit of ${maxBytes} bytes`);
  }
}

function buildRejectedResult(
  info: { readonly filename: string; readonly ext: string; readonly digest: string; readonly sizeBytes: number; readonly execType: string },
): SuiteSniffResult {
  return {
    kind: 'unknown',
    route: 'reject',
    mime: 'application/octet-stream',
    filename: info.filename,
    extension: info.ext,
    extensionMismatch: info.ext !== '',
    polyglot: false,
    executableDisguised: true,
    sha256: info.digest,
    sizeBytes: info.sizeBytes,
    flags: [{ code: 'executable_disguised', severity: 'high', message: `Rejected ${info.execType} executable payload` }],
  };
}

/**
 * Sniffs magic bytes, validates finite byte caps, rejects disguised executables and path
 * traversal, and detects extension mismatches and polyglots.
 */
export function sniffFileBuffer(
  bytes: Uint8Array,
  filename = 'upload.bin',
  options: SniffFileOptions = {},
): SuiteSniffResult {
  assertValidSniffSize(bytes, options.maxBytes ?? DEFAULT_MAX_INTAKE_BYTES);
  const safeName = assertSafeFilename(filename);
  const digest = toHex(sha256(bytes));
  const ext = extractExtension(safeName);
  const execType = detectExecutable(bytes);
  if (execType !== null) {
    return buildRejectedResult({ filename: safeName, ext, digest, sizeBytes: bytes.byteLength, execType });
  }
  const detected = detectBufferKind(bytes, ext, options.zipLimits ?? DEFAULT_ZIP_LIMITS);
  const expected = EXT_TO_KIND.get(ext);
  const mismatch = expected !== undefined && expected !== detected.kind;
  const flags = mismatch
    ? [...detected.flags, { code: 'extension_mismatch', severity: 'warn' as const, message: `Extension "${ext}" does not match sniffed content "${detected.kind}"` }]
    : detected.flags;
  return {
    kind: detected.kind,
    route: ROUTE_BY_KIND.get(detected.kind) ?? 'unknown',
    mime: MIME_BY_KIND.get(detected.kind) ?? 'application/octet-stream',
    filename: safeName,
    extension: ext,
    extensionMismatch: mismatch,
    polyglot: detected.polyglot,
    executableDisguised: false,
    sha256: digest,
    sizeBytes: bytes.byteLength,
    flags,
  };
}
