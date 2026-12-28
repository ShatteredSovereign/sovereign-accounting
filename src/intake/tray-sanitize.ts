/**
 * Intake Tray payload sanitizer. Binary PNG/JPEG/GIF/WebP/PDF/Office/ZIP drops
 * scan filename plus extracted text only — never raw document bytes as UTF-8.
 */
import { fail } from '../core/errors.ts';
import { sha256, toHex } from '../core/hash.ts';
import { neutralizeFormulaCell } from '../export/sanitize.ts';
import {
  detectBinaryFormat,
  keepPrintableExtractedText,
} from '../security/binary-sanitize.ts';
import { scanUntrustedText, type SanitizeFindingKind } from '../security/sanitizer.ts';
import { extractBuiltInPdfText } from '../suite/pdf-statement.ts';

/** Maximum allowed text payload per filed intake item (512 KiB). */
export const MAX_INTAKE_TEXT_BYTES = 512 * 1024;
/** Maximum allowed binary payload per filed intake item (8 MiB). */
export const MAX_INTAKE_BINARY_BYTES = 8 * 1024 * 1024;
const MAX_FILENAME_CHARS = 180;
const MAX_NOTE_CHARS = 1000;

/** Compact sanitizer finding summary stored on an intake tray item. */
export interface IntakeSanitizeFindingSummary {
  readonly kind: SanitizeFindingKind;
  readonly severity: 'high' | 'medium';
  readonly rule: string;
}

/** Bytes and optional text supplied when filing an intake document. */
export interface IntakePayloadSource {
  readonly filename: string;
  readonly contentText?: string;
  readonly contentBase64?: string;
  readonly contentBytes?: Uint8Array;
  readonly note?: string;
}

function stripPathAndDots(raw: string): string {
  const normalized = raw.replaceAll('\\', '/');
  const base = normalized.split('/').pop() ?? '';
  let out = base.trim();
  while (out.startsWith('.')) out = out.slice(1);
  return out.slice(0, MAX_FILENAME_CHARS);
}

function summarizeFindings(
  findings: readonly { readonly kind: SanitizeFindingKind; readonly severity: 'high' | 'medium'; readonly rule: string }[],
): readonly IntakeSanitizeFindingSummary[] {
  return findings.map((f) => ({ kind: f.kind, severity: f.severity, rule: f.rule }));
}

/** Decodes intake bytes from raw bytes, base64, or UTF-8 text. */
export function decodeIntakePayloadBytes(input: IntakePayloadSource): Uint8Array {
  if (input.contentBytes !== undefined) return input.contentBytes;
  const b64 = input.contentBase64?.trim() ?? '';
  if (b64 !== '') return Buffer.from(b64, 'base64');
  return Buffer.from(input.contentText ?? '', 'utf8');
}

function pdfHeaderPresent(bytes: Uint8Array): boolean {
  const window = Math.min(bytes.length, 1024);
  return Buffer.from(bytes.subarray(0, window)).toString('latin1').includes('%PDF-');
}

function extractedBinaryText(bytes: Uint8Array, filename: string): string {
  const format = detectBinaryFormat(bytes, filename);
  if (format !== 'pdf' || !pdfHeaderPresent(bytes)) return '';
  return keepPrintableExtractedText(extractBuiltInPdfText(bytes));
}

function assertPayloadSize(bytes: Uint8Array, binary: boolean): void {
  const limit = binary ? MAX_INTAKE_BINARY_BYTES : MAX_INTAKE_TEXT_BYTES;
  if (bytes.byteLength > limit) fail('INVALID_INPUT', `Intake document exceeds ${limit} byte limit`);
}

/** Sanitizes an intake filename and returns the formula-safe display name. */
export function sanitizeIntakeFilename(rawFilename: string): {
  readonly safeFilename: string;
  readonly flagged: boolean;
  readonly invisibleCount: number;
  readonly findings: readonly IntakeSanitizeFindingSummary[];
} {
  const scan = scanUntrustedText(rawFilename);
  const base = stripPathAndDots(scan.cleanText);
  if (base.length === 0) {
    fail('INVALID_INPUT', 'filename must contain at least one visible non-path character');
  }
  return {
    safeFilename: neutralizeFormulaCell(base),
    flagged: scan.flagged,
    invisibleCount: scan.invisibleCount,
    findings: summarizeFindings(scan.findings),
  };
}

/** Sanitizes intake payload bytes. Binary formats never scan raw document bytes as text. */
export function sanitizeIntakePayload(input: IntakePayloadSource): {
  readonly sizeBytes: number;
  readonly contentSha256: string;
  readonly sanitizedNote: string;
  readonly flagged: boolean;
  readonly invisibleCount: number;
  readonly findings: readonly IntakeSanitizeFindingSummary[];
} {
  const bytes = decodeIntakePayloadBytes(input);
  const binary = detectBinaryFormat(bytes, input.filename) !== null;
  assertPayloadSize(bytes, binary);
  const note = (input.note ?? '').slice(0, MAX_NOTE_CHARS);
  const noteScan = scanUntrustedText(note);
  const sanitizedNote = noteScan.cleanText.trim().length > 0 ? neutralizeFormulaCell(noteScan.cleanText.trim()) : '';
  if (binary) {
    const extracted = extractedBinaryText(bytes, input.filename);
    const bodyScan = extracted === '' ? { flagged: false, findings: [], invisibleCount: 0 } : scanUntrustedText(extracted);
    return {
      sizeBytes: bytes.byteLength,
      contentSha256: toHex(sha256(bytes)),
      sanitizedNote,
      flagged: bodyScan.flagged || noteScan.flagged,
      invisibleCount: bodyScan.invisibleCount + noteScan.invisibleCount,
      findings: summarizeFindings([...bodyScan.findings, ...noteScan.findings]),
    };
  }
  const text = input.contentText ?? new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  const bodyScan = scanUntrustedText(text);
  return {
    sizeBytes: Buffer.byteLength(text, 'utf8'),
    contentSha256: toHex(sha256(bodyScan.cleanText)),
    sanitizedNote,
    flagged: bodyScan.flagged || noteScan.flagged,
    invisibleCount: bodyScan.invisibleCount + noteScan.invisibleCount,
    findings: summarizeFindings([...bodyScan.findings, ...noteScan.findings]),
  };
}
