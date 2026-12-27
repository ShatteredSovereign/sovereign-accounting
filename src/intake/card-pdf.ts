/**
 * Offline PDF text extraction for credit-card statements. Uses the built-in
 * pure-JS extractor first, then local `pdftotext` when it is installed. No
 * network calls. Windows batch wrappers are invoked through cmd.exe because
 * Node refuses to spawn `.cmd` files without a shell.
 */
import { spawnSync } from 'node:child_process';
import { fail } from '../core/errors.ts';
import { scanUntrustedText } from '../security/sanitizer.ts';
import { extractBuiltInPdfText } from '../suite/pdf-statement.ts';
import { parseCardStatementText, type CardStatement } from './card-statement.ts';
import { assertPdfMagicBytes, DEFAULT_MAX_PDF_BYTES } from './pdf-extract.ts';

const PDFTOTEXT_TIMEOUT_MS = 15_000;
const PDFTOTEXT_MAX_BUFFER = 20 * 1024 * 1024;
const PDFTOTEXT_ARGS_PREFIX = ['-layout', '-enc', 'UTF-8'] as const;

/** Result of reading a PDF as a credit-card statement. */
export interface CardPdfRead {
  readonly extractorId: string;
  readonly text: string;
  readonly statement: CardStatement;
}

function stdoutIfOk(result: { error?: Error; status: number | null; stdout: string }): string | null {
  if (result.error !== undefined || result.status !== 0) return null;
  const text = result.stdout.trim();
  return text === '' ? null : text;
}

function spawnPdftotext(storedPath: string): string | null {
  const args = [...PDFTOTEXT_ARGS_PREFIX, storedPath, '-'];
  const direct = stdoutIfOk(spawnSync('pdftotext', args, {
    encoding: 'utf8', timeout: PDFTOTEXT_TIMEOUT_MS, maxBuffer: PDFTOTEXT_MAX_BUFFER, windowsHide: true,
  }));
  if (direct !== null || process.platform !== 'win32') return direct;
  // Node 24 refuses to spawn .cmd without a shell; cmd.exe is invoked with an argument list.
  return stdoutIfOk(spawnSync('cmd.exe', ['/d', '/s', '/c', 'pdftotext.cmd', ...args], {
    encoding: 'utf8', timeout: PDFTOTEXT_TIMEOUT_MS, maxBuffer: PDFTOTEXT_MAX_BUFFER, windowsHide: true,
  }));
}

function sanitize(text: string): string {
  return scanUntrustedText(text).cleanText;
}

function readWithBuiltIn(pdfBytes: Uint8Array): { extractorId: string; text: string } {
  return { extractorId: 'built-in-pdf-card', text: sanitize(extractBuiltInPdfText(pdfBytes)) };
}

/**
 * Extracts text from PDF bytes and parses Chase Ink / Umpqua Visa / generic
 * card rows. `storedPath` is the read-only source copy used only for a local
 * pdftotext fallback.
 */
export function readCardPdfStatement(
  pdfBytes: Uint8Array,
  storedPath?: string,
  maxBytes: number = DEFAULT_MAX_PDF_BYTES,
): CardPdfRead {
  if (pdfBytes.byteLength === 0 || pdfBytes.byteLength > maxBytes) {
    fail('INVALID_INPUT', `PDF byte length ${pdfBytes.byteLength} exceeds bounds (1..${maxBytes})`);
  }
  assertPdfMagicBytes(pdfBytes);
  const builtIn = readWithBuiltIn(pdfBytes);
  let statement = parseCardStatementText(builtIn.text);
  if (statement.rows.length > 0 || storedPath === undefined) {
    return { extractorId: builtIn.extractorId, text: builtIn.text, statement };
  }
  const fallback = spawnPdftotext(storedPath);
  if (fallback === null) return { extractorId: builtIn.extractorId, text: builtIn.text, statement };
  const text = sanitize(fallback);
  statement = parseCardStatementText(text);
  return { extractorId: 'pdftotext-card', text, statement };
}
