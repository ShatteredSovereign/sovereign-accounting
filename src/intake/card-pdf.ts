/**
 * Offline PDF text extraction for credit-card statements. Uses the built-in
 * pure-JS extractor first, then local `pdftotext` when it is installed. No
 * network calls. The binary is spawned with an argument list so the stored
 * PDF path is never interpreted by a shell.
 */
import { spawn, spawnSync } from 'node:child_process';
import { fail } from '../core/errors.ts';
import { scanUntrustedText } from '../security/sanitizer.ts';
import { extractBuiltInPdfText } from '../suite/pdf-statement.ts';
import { looksLikeCardStatement, parseCardStatementText, stitchFragmentedCardText, type CardStatement } from './card-statement.ts';

export { looksLikeCardStatement };
import type { CardSignOption } from './card-sign.ts';
import { assertPdfMagicBytes, DEFAULT_MAX_PDF_BYTES } from './pdf-extract.ts';

const PDFTOTEXT_TIMEOUT_MS = 15_000;
const PDFTOTEXT_MAX_BUFFER = 20 * 1024 * 1024;
const INSTALLER_LAUNCH_TIMEOUT_MS = 30 * 60 * 1000;

/**
 * Starts a verified Windows installer detached, without a shell.
 * Lives next to the other local spawn helper so UI modules never import child_process.
 */
export function launchInstaller(exe: string, args: readonly string[]): void {
  spawn(exe, [...args], {
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
    timeout: INSTALLER_LAUNCH_TIMEOUT_MS,
  }).unref();
}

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

function spawnPdftotext(storedPath: string, layout: boolean): string | null {
  const bin = process.platform === 'win32' ? 'pdftotext.exe' : 'pdftotext';
  const args = layout
    ? ['-layout', '-enc', 'UTF-8', storedPath, '-']
    : ['-enc', 'UTF-8', storedPath, '-'];
  return stdoutIfOk(spawnSync(bin, args, {
    encoding: 'utf8', timeout: PDFTOTEXT_TIMEOUT_MS, maxBuffer: PDFTOTEXT_MAX_BUFFER, windowsHide: true,
  }));
}

function sanitize(text: string): string {
  return scanUntrustedText(text).cleanText;
}

function parseExtracted(text: string, cardSign: CardSignOption): { text: string; statement: CardStatement } {
  const stitched = stitchFragmentedCardText(text);
  return { text: stitched, statement: parseCardStatementText(stitched, cardSign) };
}

function readWithBuiltIn(pdfBytes: Uint8Array): { extractorId: string; text: string } {
  return { extractorId: 'built-in-pdf-card', text: sanitize(extractBuiltInPdfText(pdfBytes)) };
}

function usable(statement: CardStatement): boolean {
  return statement.rows.length > 0 && statement.errors.length === 0;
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
  cardSign: CardSignOption = 'auto',
): CardPdfRead {
  return readCardPdfStatementInner(pdfBytes, storedPath, maxBytes, cardSign);
}

function tryPdftotext(storedPath: string, cardSign: CardSignOption, layout: boolean): CardPdfRead | null {
  const raw = spawnPdftotext(storedPath, layout);
  if (raw === null) return null;
  const parsed = parseExtracted(sanitize(raw), cardSign);
  if (parsed.statement.rows.length === 0) return null;
  if (layout && !usable(parsed.statement)) return null;
  return { extractorId: 'pdftotext-card', text: parsed.text, statement: parsed.statement };
}

function readCardPdfStatementInner(
  pdfBytes: Uint8Array,
  storedPath: string | undefined,
  maxBytes: number,
  cardSign: CardSignOption,
): CardPdfRead {
  if (pdfBytes.byteLength === 0 || pdfBytes.byteLength > maxBytes) {
    fail('INVALID_INPUT', `PDF byte length ${pdfBytes.byteLength} exceeds bounds (1..${maxBytes})`);
  }
  assertPdfMagicBytes(pdfBytes);
  const builtIn = readWithBuiltIn(pdfBytes);
  const first = parseExtracted(builtIn.text, cardSign);
  if (usable(first.statement) || storedPath === undefined) {
    return { extractorId: builtIn.extractorId, text: first.text, statement: first.statement };
  }
  return tryPdftotext(storedPath, cardSign, true)
    ?? tryPdftotext(storedPath, cardSign, false)
    ?? { extractorId: builtIn.extractorId, text: first.text, statement: first.statement };
}
