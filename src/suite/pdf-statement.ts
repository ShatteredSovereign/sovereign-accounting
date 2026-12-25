/**
 * Pure-TS PDF text extractor and bank-statement table parser with integer-cent
 * running-balance reconciliation (honoring sovereign-pdf-extract + sovereign-pdf-to-xlsx).
 * Enforces FM-009 (stream inflation caps), FM-019 (sanitization), FM-023 (bigint cents),
 * FM-027 (magic-byte check), and FM-029 (finite numeric limits).
 */
import { inflateSync } from 'node:zlib';
import { fail } from '../core/errors.ts';
import { assertPdfMagicBytes, DEFAULT_MAX_PDF_BYTES } from '../intake/pdf-extract.ts';
import { scanUntrustedText } from '../security/sanitizer.ts';
import { tryLoadSiblingModule } from './delegation.ts';
import type { PdfStatementParseResult, PdfStatementRow, SuiteReviewFlag } from './types.ts';

const MAX_DECOMPRESSED_STREAM_BYTES = 10 * 1024 * 1024;
const CENTS_PER_DOLLAR = 100n;

function unescapePdfLiteral(raw: string): string {
  return raw
    .replaceAll('\\n', '\n')
    .replaceAll('\\r', '\r')
    .replaceAll('\\t', '\t')
    .replaceAll('\\(', '(')
    .replaceAll('\\)', ')')
    .replaceAll('\\\\', '\\');
}

function extractLiterals(text: string, re: RegExp, trimEach: boolean): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(re)) {
    const raw = unescapePdfLiteral(m[1] ?? '');
    const val = trimEach ? raw.trim() : raw;
    if (val !== '') out.push(val);
  }
  return out;
}

function extractTextOperators(content: string): string[] {
  const single = extractLiterals(content, /\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj/g, true);
  const arrays: string[] = [];
  for (const m of content.matchAll(/\[([^\]]+)\]\s*TJ/g)) {
    const joined = extractLiterals(m[1] ?? '', /\(([^()\\]*(?:\\.[^()\\]*)*)\)/g, false).join('').trim();
    if (joined !== '') arrays.push(joined);
  }
  return [...single, ...arrays];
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

function inflatePdfStreams(pdfBytes: Uint8Array): string[] {
  const latin1 = Buffer.from(pdfBytes.buffer, pdfBytes.byteOffset, pdfBytes.byteLength).toString('latin1');
  const chunks: string[] = [latin1];
  let totalInflated = 0;
  for (const match of latin1.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    const inflated = tryInflateStream(match[1] ?? '');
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
  const streams = inflatePdfStreams(pdfBytes);
  const lines: string[] = [];
  for (const chunk of streams) {
    for (const line of extractTextOperators(chunk)) {
      lines.push(line);
    }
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

function normalizeDateToken(raw: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw);
  if (m === null) return raw;
  return `${m[3]}-${(m[1] ?? '').padStart(2, '0')}-${(m[2] ?? '').padStart(2, '0')}`;
}

function parseBalanceMarker(line: string, pattern: RegExp): bigint | null {
  const m = pattern.exec(line);
  if (m === null) return null;
  return parseCurrencyCents(m[1] ?? '');
}

function parseStatementRow(line: string, lineNumber: number): PdfStatementRow | null {
  const m = /^(\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{4})\s+(.+?)\s+([+-]?\(?\$?[\d,]+\.\d{2}\)?)(?:\s+([+-]?\(?\$?[\d,]+\.\d{2}\)?))?$/.exec(
    line.trim(),
  );
  if (m === null) return null;
  const amountCents = parseCurrencyCents(m[3] ?? '');
  if (amountCents === null) return null;
  const runningBalanceCents = m[4] !== undefined ? parseCurrencyCents(m[4]) : null;
  return {
    lineNumber,
    date: normalizeDateToken(m[1] ?? ''),
    description: (m[2] ?? '').trim(),
    amountCents,
    runningBalanceCents,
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

/**
 * Parses bank-statement rows and opening/closing balances from extracted PDF text,
 * verifying exact integer-cent balance reconciliation.
 */
function scanStatementLines(text: string): {
  rows: PdfStatementRow[];
  opening: bigint | null;
  closing: bigint | null;
} {
  const rows: PdfStatementRow[] = [];
  let opening: bigint | null = null;
  let closing: bigint | null = null;
  const lines = text.split(/\r?\n/);
  const openRe = /(?:opening|beginning)\s+balance[:\s]+([+-]?\(?\$?[\d,]+\.\d{2}\)?)/i;
  const closeRe = /(?:closing|ending)\s+balance[:\s]+([+-]?\(?\$?[\d,]+\.\d{2}\)?)/i;
  for (let i = 0; i < lines.length; i += 1) {
    const line = (lines[i] ?? '').trim();
    if (line === '') continue;
    const o = parseBalanceMarker(line, openRe);
    if (o !== null) { opening = o; continue; }
    const c = parseBalanceMarker(line, closeRe);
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
