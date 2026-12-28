/**
 * Pure-TS legacy Office OLE2/CFBF (.doc, .xls, .ppt) validator and text extractor
 * honoring sovereign-legacy-office-extract. Enforces FM-028 (bounded sector/stream reads),
 * FM-029 (finite caps), and FM-012/FM-019 (zero-LLM text sanitization).
 */
import { fail } from '../core/errors.ts';
import { keepPrintableExtractedText } from '../security/binary-sanitize.ts';
import { scanUntrustedText, type SanitizeFinding } from '../security/sanitizer.ts';
import { tryLoadSiblingModule } from './delegation.ts';
import {
  computeSuiteReviewTier,
  type SuiteReviewFlag,
  type SuiteReviewTier,
} from './types.ts';

const OLE2_MAGIC: readonly number[] = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const MIN_OLE2_HEADER_BYTES = 512;
const MIN_SECTOR_SHIFT = 9;
const MAX_SECTOR_SHIFT = 12;
const MAX_EXTRACTED_CHARS = 256 * 1024;
const MIN_RUN_LEN = 4;
const ASCII_PRINT_MIN = 32;
const ASCII_PRINT_MAX = 126;

/** Result of legacy OLE2 (.doc/.xls/.ppt) extraction. */
export interface LegacyOfficeExtractionResult {
  readonly kind: 'doc' | 'xls' | 'ppt';
  readonly extractorId: string;
  readonly delegated: boolean;
  readonly rawText: string;
  readonly sanitizedText: string;
  readonly fidelityScore: number;
  readonly reviewTier: SuiteReviewTier;
  readonly reviewFlags: readonly SuiteReviewFlag[];
  readonly flagged: boolean;
  readonly sanitizerFindings: readonly SanitizeFinding[];
}

/** Validates OLE2 magic bytes and header sector shift bounds (FM-028). */
export function assertValidOle2Header(bytes: Uint8Array): { readonly sectorSize: number } {
  if (bytes.byteLength < MIN_OLE2_HEADER_BYTES) {
    fail('INVALID_INPUT', 'legacy Office file is smaller than 512-byte OLE2 header');
  }
  for (let i = 0; i < OLE2_MAGIC.length; i += 1) {
    if (bytes[i] !== OLE2_MAGIC[i]) {
      fail('INVALID_INPUT', 'invalid OLE2 Compound Binary File magic signature');
    }
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sectorShift = view.getUint16(30, true);
  if (sectorShift < MIN_SECTOR_SHIFT || sectorShift > MAX_SECTOR_SHIFT) {
    fail('INVALID_INPUT', `invalid OLE2 sector shift ${sectorShift} (expected 9..12)`);
  }
  return { sectorSize: 1 << sectorShift };
}

function isPrintableAscii(code: number): boolean {
  return code === 9 || code === 10 || code === 13 || (code >= ASCII_PRINT_MIN && code <= ASCII_PRINT_MAX);
}

function flushRun(runs: string[], buf: string): string {
  const trimmed = buf.trim();
  if (trimmed.length >= MIN_RUN_LEN) runs.push(trimmed);
  return '';
}

function isRunChar(bytes: Uint8Array, idx: number, step: 1 | 2): boolean {
  const hiZero = step === 1 || bytes[idx + 1] === 0;
  return hiZero && isPrintableAscii(bytes[idx] ?? 0);
}

function extractStepRuns(bytes: Uint8Array, step: 1 | 2): string[] {
  const runs: string[] = [];
  let buf = '';
  const limit = bytes.byteLength - (step - 1);
  for (let i = MIN_OLE2_HEADER_BYTES; i < limit; i += step) {
    if (buf.length >= MAX_EXTRACTED_CHARS) break;
    buf = isRunChar(bytes, i, step) ? buf + String.fromCharCode(bytes[i] ?? 0) : flushRun(runs, buf);
  }
  flushRun(runs, buf);
  return runs;
}

function extractAsciiRuns(bytes: Uint8Array): string[] {
  return extractStepRuns(bytes, 1);
}

function extractUtf16Runs(bytes: Uint8Array): string[] {
  return extractStepRuns(bytes, 2);
}

function dedupeRuns(runs: readonly string[]): string {
  const seen = new Set<string>();
  const out: string[] = [];
  const skipNames = new Set(['Root Entry', 'WordDocument', 'Workbook', 'Book', 'PowerPoint Document']);
  for (const r of runs) {
    if (skipNames.has(r) || seen.has(r)) continue;
    seen.add(r);
    out.push(r);
  }
  return out.join('\n').slice(0, MAX_EXTRACTED_CHARS);
}

/** Extracts text from legacy OLE2 .doc/.xls/.ppt buffers with conservative fidelity flags and sanitization. */
export async function extractLegacyOfficeWithSuite(
  bytes: Uint8Array,
  kind: 'doc' | 'xls' | 'ppt',
): Promise<LegacyOfficeExtractionResult> {
  assertValidOle2Header(bytes);
  const flags: SuiteReviewFlag[] = [
    {
      code: 'legacy_binary_format',
      severity: 'warn',
      message: `Legacy binary .${kind} container extracted; verify critical numbers against source`,
    },
  ];
  const sibling = await tryLoadSiblingModule('sovereign-legacy-office-extract');
  const delegated = sibling !== null && typeof sibling['extractBuffer'] === 'function';
  let rawText: string;
  if (delegated) {
    const fn = sibling['extractBuffer'] as (buf: Uint8Array) => Promise<{ text?: string }>;
    const res = await fn(bytes);
    rawText = typeof res.text === 'string' ? res.text : '';
  } else {
    rawText = dedupeRuns([...extractUtf16Runs(bytes), ...extractAsciiRuns(bytes)]);
  }
  if (rawText.trim() === '') {
    flags.push({
      code: 'legacy_empty_extraction',
      severity: 'high',
      message: 'No readable text runs recovered from legacy OLE2 container',
    });
  }
  const scanned = scanUntrustedText(keepPrintableExtractedText(rawText));
  const fidelityScore = rawText.trim() === '' ? 35 : 75;
  return {
    kind,
    extractorId: delegated ? 'sovereign-legacy-office-extract' : 'built-in-legacy-ole2',
    delegated,
    rawText,
    sanitizedText: scanned.cleanText,
    fidelityScore,
    reviewTier: computeSuiteReviewTier(fidelityScore, flags),
    reviewFlags: flags,
    flagged: scanned.flagged,
    sanitizerFindings: scanned.findings,
  };
}
