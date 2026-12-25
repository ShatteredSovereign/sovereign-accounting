/**
 * Pure-TS PDF text extractor and bank-statement table parser with integer-cent
 * running-balance reconciliation (honoring sovereign-pdf-extract + sovereign-pdf-to-xlsx).
 * Uses strictly O(n) linear scanners (FM-013), FM-009 inflation caps, FM-019 sanitization,
 * FM-023 bigint cents, FM-027 magic-byte checks, and FM-029 finite numeric limits.
 */
import { inflateSync } from 'node:zlib';
import { fail } from '../core/errors.ts';
import { assertPdfMagicBytes, DEFAULT_MAX_PDF_BYTES } from '../intake/pdf-extract.ts';
import { scanUntrustedText } from '../security/sanitizer.ts';
import { tryLoadSiblingModule } from './delegation.ts';
import type { PdfStatementParseResult, PdfStatementRow, SuiteReviewFlag } from './types.ts';

const MAX_DECOMPRESSED_STREAM_BYTES = 10 * 1024 * 1024;
const CENTS_PER_DOLLAR = 100n;
const DATE_ISO_RE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_US_RE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
const OPEN_MARKERS = ['opening balance', 'beginning balance'];
const CLOSE_MARKERS = ['closing balance', 'ending balance'];

function unescapePdfLiteral(raw: string): string {
  return raw
    .replaceAll('\\n', '\n')
    .replaceAll('\\r', '\r')
    .replaceAll('\\t', '\t')
    .replaceAll('\\(', '(')
    .replaceAll('\\)', ')')
    .replaceAll('\\\\', '\\');
}

function readBalancedLiteral(src: string, openIdx: number): { value: string; nextIdx: number } | null {
  let i = openIdx + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\\') { i += 2; continue; }
    if (ch === ')') return { value: unescapePdfLiteral(src.slice(openIdx + 1, i)), nextIdx: i + 1 };
    i += 1;
  }
  return null;
}

function extractLiteralsFromSpan(span: string): string {
  const parts: string[] = [];
  let pos = span.indexOf('(');
  while (pos >= 0) {
    const lit = readBalancedLiteral(span, pos);
    if (lit === null) break;
    parts.push(lit.value);
    pos = span.indexOf('(', lit.nextIdx);
  }
  return parts.join('').trim();
}

function extractTjArrays(content: string): string[] {
  const out: string[] = [];
  let pos = content.indexOf('[');
  while (pos >= 0) {
    const close = content.indexOf(']', pos + 1);
    if (close < 0) break;
    if (content.slice(close + 1, close + 6).trimStart().startsWith('TJ')) {
      const joined = extractLiteralsFromSpan(content.slice(pos + 1, close));
      if (joined !== '') out.push(joined);
    }
    pos = content.indexOf('[', close + 1);
  }
  return out;
}

function extractSingleTj(content: string): string[] {
  const out: string[] = [];
  let pos = content.indexOf('(');
  while (pos >= 0) {
    const lit = readBalancedLiteral(content, pos);
    if (lit === null) break;
    if (content.slice(lit.nextIdx, lit.nextIdx + 6).trimStart().startsWith('Tj')) {
      const val = lit.value.trim();
      if (val !== '') out.push(val);
    }
    pos = content.indexOf('(', lit.nextIdx);
  }
  return out;
}

function tryInflateStream(body: string): Buffer | null {
  if (body.length === 0) return null;
  try {
    return inflateSync(Buffer.from(body, 'latin1'), { maxOutputLength: MAX_DECOMPRESSED_STREAM_BYTES });
  } catch {
    // intentional-fallback: uncompressed or non-Flate PDF stream; raw latin1 chunk is already scanned.
    return null;
  }
}

function nextStreamSpan(latin1: string, from: number): { body: string; nextPos: number } | null {
  const start = latin1.indexOf('stream', from);
  if (start < 0) return null;
  let bodyStart = start + 6;
  if (latin1[bodyStart] === '\r') bodyStart += 1;
  if (latin1[bodyStart] === '\n') bodyStart += 1;
  const end = latin1.indexOf('endstream', bodyStart);
  if (end < 0) return null;
  let bodyEnd = end;
  if (bodyEnd > bodyStart && latin1[bodyEnd - 1] === '\n') bodyEnd -= 1;
  if (bodyEnd > bodyStart && latin1[bodyEnd - 1] === '\r') bodyEnd -= 1;
  return { body: latin1.slice(bodyStart, bodyEnd), nextPos: end + 9 };
}

function inflatePdfStreams(pdfBytes: Uint8Array): string[] {
  const latin1 = Buffer.from(pdfBytes.buffer, pdfBytes.byteOffset, pdfBytes.byteLength).toString('latin1');
  const chunks: string[] = [latin1];
  let totalInflated = 0;
  let pos = 0;
  while (pos < latin1.length) {
    const span = nextStreamSpan(latin1, pos);
    if (span === null) break;
    pos = span.nextPos;
    const inflated = tryInflateStream(span.body);
    if (inflated === null) continue;
    totalInflated += inflated.byteLength;
    if (totalInflated > MAX_DECOMPRESSED_STREAM_BYTES) {
      fail('INVALID_INPUT', 'PDF decompressed streams exceed safety cap');
    }
    chunks.push(inflated.toString('latin1'));
  }
  return chunks;
}

/** Extracts text lines from a PDF buffer using pure TypeScript without external dependencies. */
export function extractBuiltInPdfText(
  pdfBytes: Uint8Array,
  maxBytes: number = DEFAULT_MAX_PDF_BYTES,
): string {
  if (!Number.isFinite(maxBytes) || maxBytes < 1) {
    fail('INVALID_INPUT', 'maxBytes must be a finite positive integer');
  }
  if (pdfBytes.byteLength > maxBytes) {
    fail('INVALID_INPUT', `PDF size ${pdfBytes.byteLength} exceeds limit of ${maxBytes} bytes`);
  }
  assertPdfMagicBytes(pdfBytes);
  const lines: string[] = [];
  for (const chunk of inflatePdfStreams(pdfBytes)) {
    lines.push(...extractSingleTj(chunk), ...extractTjArrays(chunk));
  }
  return lines.join('\n');
}

/** Parses a signed currency token into exact bigint cents without floating-point math (FM-023). */
export function parseCurrencyCents(token: string): bigint | null {
  const cleaned = token.trim().replaceAll(',', '').replaceAll('$', '');
  const parensNeg = cleaned.startsWith('(') && cleaned.endsWith(')');
  const core = parensNeg ? cleaned.slice(1, -1).trim() : cleaned;
  const m = /^([+-]?)(\d+)(?:\.(\d{1,2}))?$/.exec(core);
  if (m === null) return null;
  const negative = parensNeg || m[1] === '-';
  const dollars = BigInt(m[2] ?? '0');
  const frac = (m[3] ?? '0').padEnd(2, '0');
  const cents = dollars * CENTS_PER_DOLLAR + BigInt(frac);
  return negative ? -cents : cents;
}

function normalizeDateToken(raw: string): string | null {
  if (DATE_ISO_RE.test(raw)) return raw;
  const m = DATE_US_RE.exec(raw);
  if (m === null) return null;
  return `${m[3]}-${(m[1] ?? '').padStart(2, '0')}-${(m[2] ?? '').padStart(2, '0')}`;
}

function parseBalanceMarker(line: string, markers: readonly string[]): bigint | null {
  const lower = line.toLowerCase();
  if (!markers.some((mk) => lower.includes(mk))) return null;
  const tokens = line.trim().split(/\s+/);
  for (let i = tokens.length - 1; i >= 0; i -= 1) {
    const cents = parseCurrencyCents(tokens[i] ?? '');
    if (cents !== null) return cents;
  }
  return null;
}

function extractTrailingAmounts(
  tokens: readonly string[],
): { amountCents: bigint; runningBalanceCents: bigint | null; descEnd: number } | null {
  const last = parseCurrencyCents(tokens[tokens.length - 1] ?? '');
  if (last === null) return null;
  const prev = tokens.length >= 4 ? parseCurrencyCents(tokens[tokens.length - 2] ?? '') : null;
  return prev !== null
    ? { amountCents: prev, runningBalanceCents: last, descEnd: tokens.length - 2 }
    : { amountCents: last, runningBalanceCents: null, descEnd: tokens.length - 1 };
}

function parseStatementRow(line: string, lineNumber: number): PdfStatementRow | null {
  const tokens = line.trim().split(/\s+/);
  const date = tokens.length >= 3 ? normalizeDateToken(tokens[0] ?? '') : null;
  const amounts = date !== null ? extractTrailingAmounts(tokens) : null;
  if (date === null || amounts === null) return null;
  const description = tokens.slice(1, amounts.descEnd).join(' ').trim();
  if (description === '') return null;
  return {
    lineNumber,
    date,
    description,
    amountCents: amounts.amountCents,
    runningBalanceCents: amounts.runningBalanceCents,
  };
}

function verifyRunningBalances(
  opening: bigint,
  rows: readonly PdfStatementRow[],
  flags: SuiteReviewFlag[],
): bigint {
  let running = opening;
  for (const row of rows) {
    running += row.amountCents;
    if (row.runningBalanceCents !== null && row.runningBalanceCents !== running) {
      flags.push({
        code: 'pdf_running_balance_mismatch',
        severity: 'high',
        location: `line ${row.lineNumber}`,
        message: `Row ${row.lineNumber} running balance mismatch: expected ${running}c, saw ${row.runningBalanceCents}c`,
      });
    }
  }
  return running;
}

function scanStatementLines(text: string): {
  rows: PdfStatementRow[];
  opening: bigint | null;
  closing: bigint | null;
} {
  const rows: PdfStatementRow[] = [];
  let opening: bigint | null = null;
  let closing: bigint | null = null;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = (lines[i] ?? '').trim();
    if (line === '') continue;
    const o = parseBalanceMarker(line, OPEN_MARKERS);
    if (o !== null) { opening = o; continue; }
    const c = parseBalanceMarker(line, CLOSE_MARKERS);
    if (c !== null) { closing = c; continue; }
    const row = parseStatementRow(line, i + 1);
    if (row !== null) rows.push(row);
  }
  return { rows, opening, closing };
}

/**
 * Parses bank-statement rows and opening/closing balances from extracted PDF text,
 * verifying exact integer-cent balance reconciliation.
 */
export function parsePdfBankStatement(text: string): PdfStatementParseResult {
  const flags: SuiteReviewFlag[] = [];
  const { rows, opening, closing } = scanStatementLines(text);
  const computed = opening !== null ? verifyRunningBalances(opening, rows, flags) : null;
  const hasBoth = computed !== null && closing !== null;
  const discrepancy = hasBoth ? closing - computed : 0n;
  if (hasBoth && discrepancy !== 0n) {
    flags.push({
      code: 'pdf_statement_unbalanced',
      severity: 'high',
      message: `PDF statement closing balance differs from computed total by ${discrepancy} cents`,
    });
  }
  return {
    rows,
    openingBalanceCents: opening,
    closingBalanceCents: closing,
    computedClosingCents: computed,
    balanced: hasBoth && discrepancy === 0n && flags.length === 0,
    discrepancyCents: discrepancy,
    reviewFlags: flags,
  };
}

/** Extracts and sanitizes a PDF buffer, delegating to sovereign-pdf-extract when installed. */
export async function extractPdfWithSuite(
  pdfBytes: Uint8Array,
  maxBytes: number = DEFAULT_MAX_PDF_BYTES,
): Promise<{
  readonly extractorId: string;
  readonly delegated: boolean;
  readonly rawText: string;
  readonly sanitizedText: string;
  readonly flagged: boolean;
  readonly findings: ReturnType<typeof scanUntrustedText>['findings'];
  readonly statement: PdfStatementParseResult;
}> {
  assertPdfMagicBytes(pdfBytes);
  const sibling = await tryLoadSiblingModule('sovereign-pdf-extract');
  const delegated = sibling !== null && typeof sibling['extractPdfText'] === 'function';
  const rawText = delegated
    ? await (sibling['extractPdfText'] as (buf: Uint8Array) => Promise<string>)(pdfBytes)
    : extractBuiltInPdfText(pdfBytes, maxBytes);
  const scanned = scanUntrustedText(rawText);
  const statement = parsePdfBankStatement(scanned.cleanText);
  return {
    extractorId: delegated ? 'sovereign-pdf-extract' : 'built-in-pdf-statement',
    delegated,
    rawText,
    sanitizedText: scanned.cleanText,
    flagged: scanned.flagged,
    findings: scanned.findings,
    statement,
  };
}
