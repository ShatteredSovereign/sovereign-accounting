/**
 * Pure, zero-dependency OFX / QFX / QBO (SGML 1.x and XML 2.x) bank and credit-card
 * statement parser with FITID idempotency keys, exact integer-cent amounts, linear-time
 * scanning (FM-013, FM-023, FM-024, FM-029), and deterministic zero-LLM untrusted-text scanning.
 */
import { fail } from '../core/errors.ts';
import { parseMoney } from '../core/money.ts';
import { isoDate } from '../core/validate.ts';
import { scanUntrustedText } from '../security/sanitizer.ts';

/** Maximum OFX/QFX/QBO file size accepted by parseOfxStatement (20 MiB). */
export const MAX_OFX_BYTES = 20 * 1024 * 1024;
/** Maximum transactions accepted in a single OFX/QFX/QBO file. */
export const MAX_OFX_TRANSACTIONS = 50_000;
const ISO_DATE_DIGITS = 8;

/** One parsed OFX/QFX/QBO statement transaction. */
export interface OfxTransaction {
  readonly fitId: string;
  readonly trnType: string;
  readonly date: string;
  readonly amountCents: bigint;
  readonly name: string;
  readonly memo: string;
  readonly securityFlags: readonly string[];
}

/** Parsed OFX/QFX/QBO bank or credit-card statement. */
export interface OfxStatement {
  readonly accountId: string | null;
  readonly accountType: string | null;
  readonly currency: string;
  readonly ledgerBalanceCents: bigint | null;
  readonly ledgerBalanceDate: string | null;
  readonly transactions: readonly OfxTransaction[];
  readonly duplicateFitIds: readonly string[];
}

function parseOfxDate(raw: string): string {
  const digits = raw.trim().slice(0, ISO_DATE_DIGITS);
  if (!/^[0-9]{8}$/.test(digits)) {
    fail('INVALID_INPUT', `invalid OFX date "${raw}"`);
  }
  return isoDate(`${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`);
}

function parseOfxAmount(raw: string): bigint {
  const trimmed = raw.trim();
  const normalized = /^-?[0-9]+$/.test(trimmed) ? `${trimmed}.00` : trimmed;
  return parseMoney(normalized);
}

function extractTag(block: string, tag: string): string | null {
  const open = `<${tag.toUpperCase()}>`;
  const upper = block.toUpperCase();
  const idx = upper.indexOf(open);
  if (idx < 0) return null;
  const start = idx + open.length;
  const nextTag = block.indexOf('<', start);
  const nextNl = block.indexOf('\n', start);
  const candidates = [nextTag, nextNl].filter((n) => n >= 0);
  const end = candidates.length === 0 ? block.length : Math.min(...candidates);
  return block.slice(start, end).trim();
}

function splitTransactionBlocks(text: string): string[] {
  const upper = text.toUpperCase();
  const blocks: string[] = [];
  let cursor = 0;
  for (;;) {
    const start = upper.indexOf('<STMTTRN>', cursor);
    if (start < 0) break;
    const end = upper.indexOf('</STMTTRN>', start);
    if (end < 0) fail('INVALID_INPUT', 'unterminated <STMTTRN> block in OFX statement');
    blocks.push(text.slice(start + '<STMTTRN>'.length, end));
    if (blocks.length > MAX_OFX_TRANSACTIONS) {
      fail('INVALID_INPUT', `OFX statement exceeds maximum of ${MAX_OFX_TRANSACTIONS} transactions`);
    }
    cursor = end + '</STMTTRN>'.length;
  }
  return blocks;
}

function requireTag(block: string, tag: string): string {
  const val = extractTag(block, tag);
  if (val === null || val === '') {
    fail('INVALID_INPUT', `OFX <STMTTRN> missing required ${tag}`);
  }
  return val;
}

function parseTransactionBlock(block: string): OfxTransaction {
  const fitId = requireTag(block, 'FITID');
  const rawDate = requireTag(block, 'DTPOSTED');
  const rawAmt = requireTag(block, 'TRNAMT');
  const nameRaw = extractTag(block, 'NAME') ?? '';
  const memoRaw = extractTag(block, 'MEMO') ?? '';
  const scan = scanUntrustedText(`${nameRaw} ${memoRaw}`);
  return {
    fitId,
    trnType: extractTag(block, 'TRNTYPE') ?? 'OTHER',
    date: parseOfxDate(rawDate),
    amountCents: parseOfxAmount(rawAmt),
    name: scanUntrustedText(nameRaw).cleanText,
    memo: scanUntrustedText(memoRaw).cleanText,
    securityFlags: scan.flagged ? [...new Set(scan.findings.map((f) => f.kind))] : [],
  };
}

function parseLedgerBalance(text: string): { cents: bigint | null; date: string | null } {
  const upper = text.toUpperCase();
  const start = upper.indexOf('<LEDGERBAL>');
  if (start < 0) return { cents: null, date: null };
  const end = upper.indexOf('</LEDGERBAL>', start);
  const slice = end < 0 ? text.slice(start) : text.slice(start, end);
  const amt = extractTag(slice, 'BALAMT');
  const dt = extractTag(slice, 'DTASOF');
  return {
    cents: amt === null ? null : parseOfxAmount(amt),
    date: dt === null ? null : parseOfxDate(dt),
  };
}

/**
 * Parse an OFX, QFX, or QBO bank/credit-card statement into deterministic integer-cent
 * transactions, deduplicating FITIDs and flagging untrusted text findings.
 */
export function parseOfxStatement(input: string | Uint8Array): OfxStatement {
  const bytes = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  if (bytes.byteLength > MAX_OFX_BYTES) {
    fail('INVALID_INPUT', `OFX statement exceeds ${MAX_OFX_BYTES} byte limit`);
  }
  const text = Buffer.from(bytes).toString('utf8');
  if (!text.toUpperCase().includes('<OFX>')) {
    fail('INVALID_INPUT', 'input does not appear to be an OFX/QFX/QBO statement (missing <OFX>)');
  }
  const blocks = splitTransactionBlocks(text);
  const seenFitIds = new Set<string>();
  const duplicateFitIds: string[] = [];
  const transactions: OfxTransaction[] = [];
  for (const block of blocks) {
    const tx = parseTransactionBlock(block);
    if (seenFitIds.has(tx.fitId)) {
      duplicateFitIds.push(tx.fitId);
      continue;
    }
    seenFitIds.add(tx.fitId);
    transactions.push(tx);
  }
  const bal = parseLedgerBalance(text);
  return {
    accountId: extractTag(text, 'ACCTID'),
    accountType: extractTag(text, 'ACCTTYPE'),
    currency: extractTag(text, 'CURDEF') ?? 'USD',
    ledgerBalanceCents: bal.cents,
    ledgerBalanceDate: bal.date,
    transactions,
    duplicateFitIds,
  };
}
