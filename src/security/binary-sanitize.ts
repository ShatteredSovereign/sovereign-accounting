/**
 * Binary-aware sanitizer: detect PNG/JPEG/GIF/WebP/PDF/OOXML/OLE2/ZIP and scan only
 * extracted text, filenames, and metadata — never raw binary bytes as text.
 */
import { scanUntrustedText, type SanitizeResult } from './sanitizer.ts';

export { scanUntrustedText };

/** Document formats whose raw bytes must never be scanned as UTF-8 text. */
export type BinaryDocumentFormat =
  | 'png' | 'jpeg' | 'gif' | 'webp' | 'pdf' | 'zip' | 'xlsx' | 'xls' | 'docx' | 'doc';

const EMPTY_SCAN: SanitizeResult = {
  cleanText: '',
  flagged: false,
  findings: [],
  invisibleCount: 0,
  truncated: false,
};

const MAGIC_FORMATS: readonly (readonly [BinaryDocumentFormat, readonly number[]])[] = [
  ['png', [0x89, 0x50, 0x4e, 0x47]],
  ['jpeg', [0xff, 0xd8, 0xff]],
  ['gif', [0x47, 0x49, 0x46, 0x38]],
  ['zip', [0x50, 0x4b, 0x03, 0x04]],
  ['doc', [0xd0, 0xcf, 0x11, 0xe0]],
];

const EXT_FORMATS = new Map<string, BinaryDocumentFormat>([
  ['.png', 'png'], ['.jpg', 'jpeg'], ['.jpeg', 'jpeg'], ['.gif', 'gif'], ['.webp', 'webp'],
  ['.pdf', 'pdf'], ['.xlsx', 'xlsx'], ['.docx', 'docx'], ['.xls', 'xls'], ['.zip', 'zip'],
]);

function hasPrefix(bytes: Uint8Array, prefix: readonly number[]): boolean {
  if (bytes.length < prefix.length) return false;
  return prefix.every((b, i) => bytes[i] === b);
}

function latinHead(bytes: Uint8Array, n: number): string {
  return Buffer.from(bytes.subarray(0, Math.min(bytes.length, n))).toString('latin1');
}

function zipInnerFormat(bytes: Uint8Array, filename: string): BinaryDocumentFormat {
  const dot = filename.lastIndexOf('.');
  const fromExt = dot < 0 ? undefined : EXT_FORMATS.get(filename.toLowerCase().slice(dot));
  if (fromExt === 'xlsx' || fromExt === 'docx') return fromExt;
  const head = latinHead(bytes, 4096);
  if (head.includes('xl/workbook')) return 'xlsx';
  if (head.includes('word/document')) return 'docx';
  return 'zip';
}

function magicFormat(bytes: Uint8Array, filename: string): BinaryDocumentFormat | null {
  const hit = MAGIC_FORMATS.find(([, prefix]) => hasPrefix(bytes, prefix));
  if (hit === undefined) return null;
  if (hit[0] === 'zip') return zipInnerFormat(bytes, filename);
  if (hit[0] === 'doc' && filename.toLowerCase().endsWith('.xls')) return 'xls';
  return hit[0];
}

/** Returns the binary format when magic bytes or extension identify a non-text document. */
export function detectBinaryFormat(bytes: Uint8Array, filename = ''): BinaryDocumentFormat | null {
  const magic = magicFormat(bytes, filename);
  if (magic !== null) return magic;
  const head = latinHead(bytes, 1024);
  if (head.startsWith('RIFF') && latinHead(bytes, 12).includes('WEBP')) return 'webp';
  if (head.includes('%PDF-')) return 'pdf';
  const dot = filename.lastIndexOf('.');
  return dot < 0 ? null : (EXT_FORMATS.get(filename.toLowerCase().slice(dot)) ?? null);
}

/** True when a character is ordinary printable text or common whitespace. */
export function isPrintableExtractedChar(ch: string): boolean {
  const cp = ch.codePointAt(0) ?? 0;
  if (cp === 0x09 || cp === 0x0a || cp === 0x0d) return true;
  if (cp < 0x20 || cp === 0x7f) return false;
  return cp < 0x80 || cp > 0x9f;
}

/** Drops binary control bytes from extractor output so clean PDFs do not flag as text. */
export function keepPrintableExtractedText(text: string): string {
  let out = '';
  for (const ch of text) {
    if (isPrintableExtractedChar(ch)) out += ch;
  }
  return out;
}

function mergeScans(parts: readonly SanitizeResult[]): SanitizeResult {
  const findings = parts.flatMap((p) => p.findings).slice(0, 128);
  return {
    cleanText: parts.map((p) => p.cleanText).filter((t) => t !== '').join('\n'),
    flagged: findings.length > 0,
    findings,
    invisibleCount: parts.reduce((n, p) => n + p.invisibleCount, 0),
    truncated: parts.some((p) => p.truncated),
  };
}

/** Input for scanning a document that may be binary. */
export interface ScanDocumentInput {
  readonly bytes: Uint8Array;
  readonly filename: string;
  readonly extractedText?: string;
  readonly metadataText?: string;
}

function scanOptional(text: string): SanitizeResult {
  return text === '' ? EMPTY_SCAN : scanUntrustedText(text);
}

/**
 * Sanitizes a document. Binary formats scan filename + extracted text + metadata only.
 * Text formats decode UTF-8 and run the existing untrusted-text scanner.
 */
export function scanUntrustedDocument(input: ScanDocumentInput): SanitizeResult {
  const nameScan = scanUntrustedText(input.filename);
  const format = detectBinaryFormat(input.bytes, input.filename);
  if (format === null) {
    const raw = new TextDecoder('utf-8', { fatal: false }).decode(input.bytes);
    return mergeScans([nameScan, scanUntrustedText(raw)]);
  }
  return mergeScans([
    nameScan,
    scanOptional(keepPrintableExtractedText(input.extractedText ?? '')),
    scanOptional(keepPrintableExtractedText(input.metadataText ?? '')),
  ]);
}
