/**
 * Accounting-specific redaction for feedback reports: bank statement rows,
 * account and routing numbers, amounts of money and the folders that books
 * live in (which are often named after a client). Pattern based and best
 * effort, like the rest of the redaction; the user always reviews the result.
 *
 * @packageDocumentation
 */

const ROW = '[REDACTED:bank-row]';
const ACCOUNT = '[REDACTED:account-number]';
const AMOUNT = '[REDACTED:amount]';
const BOOKS = '[REDACTED:books-path]';

const DATE = /(?:\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b|\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}-[A-Za-z]{3}-\d{2,4}\b|\b[A-Za-z]{3} \d{1,2},? \d{4}\b)/;
const MONEY = /(?:[$€£]\s?\(?-?\d[\d,]*(?:\.\d+)?\)?|(?<![\w.])[-+(]?(?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2}\)?-?(?![\w.]))/;
/** A line holding only an amount, such as a statement total split across lines. */
const AMOUNT_ONLY = /^[\s"',;]*[-+(]?[$€£]?\d[\d,]*\.\d{2}\)?-?[\s"',;]*$/;
const HEADER_WORD = /\b(?:date|description|amount|balance|debit|credit|payee|memo|details|transaction|withdrawal|deposit|reference|account|amt|summary|total|type|check)\b/gi;

/** Split a line into fields on one separator, respecting double quotes. */
function fields(line: string, sep: string): string[] {
  const out: string[] = [];
  let current = '';
  let quoted = false;
  for (const ch of line) {
    if (ch === '"') quoted = !quoted;
    else if (ch === sep && !quoted) {
      out.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  out.push(current);
  return out;
}

/** The separator that splits a line into the most fields. */
function bestFields(line: string): string[] {
  let best: string[] = [line];
  for (const sep of [',', ';', '\t']) {
    const parts = fields(line, sep);
    if (parts.length > best.length) best = parts;
  }
  return best;
}

/**
 * True when the fields look like CSV rather than a sentence: no field is a run of several ordinary words,
 * and at least one field is empty, a number, a date or a single word.
 */
function csvLike(parts: readonly string[]): boolean {
  const clean = parts.map((p) => p.trim().replace(/^"|"$/g, '').trim());
  // A sentence has a field of several ordinary words starting in lower case ("and it cost $5.00"); CSV fields are short or capitalised.
  return !clean.some((p) => /^[a-z]/.test(p) && p.replace(/[$€£\d.,()\-+]/g, ' ').trim().split(/\s+/).filter(Boolean).length >= 3);
}

/** True for a bank or card statement row or header, or a JSON object holding one transaction. */
const MAX_BANK_LINE_LEN = 4000;
const MAX_JOINED_QUOTED_LINES = 200;
const MAX_JOINED_JSON_LINES = 50;
const MIN_ACCOUNT_DIGITS = 6;
const DATE_PREFIX_LEN = 20;
const MAX_DATE_PREFIX_INDEX = 8;
const MISSING_DATE_INDEX = 99;
const NEXT_TOKEN_SLICE_LEN = 3;

function isBankJsonLine(trimmed: string): boolean {
  if (!/\{\s*"/.test(trimmed)) return false;
  if (!/"(?:amount|date|description|memo|balance|payee)"\s*:/i.test(trimmed)) return false;
  return DATE.test(trimmed) || MONEY.test(trimmed);
}

function isMoneyRow(trimmed: string, parts: readonly string[]): boolean {
  if (!MONEY.test(trimmed)) return false;
  return DATE.test(trimmed) || csvLike(parts) || parts.some((p) => p.trim().startsWith('"'));
}

function isBankHeader(trimmed: string, parts: readonly string[]): boolean {
  const words = new Set((trimmed.match(HEADER_WORD) ?? []).map((w) => w.toLowerCase()));
  const numeric = parts.filter((p) => /\d/.test(p)).length;
  return words.size >= 2 && numeric <= 1 && csvLike(parts);
}

function isBankLine(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed.length > MAX_BANK_LINE_LEN) return false;
  if (isBankJsonLine(trimmed)) return true;
  const parts = bestFields(trimmed);
  if (parts.length < 3) return AMOUNT_ONLY.test(trimmed);
  return isMoneyRow(trimmed, parts) || isBankHeader(trimmed, parts);
}

/** Replace each bank-statement line with a marker, collapsing runs of them into one. */
/** A record that begins with a date or a short uppercase marker such as DEBIT, as statement rows do. */
function hasOddQuotes(s: string): boolean {
  return (s.match(/"/g) ?? []).length % 2 === 1;
}

function startsLikeRow(record: string): boolean {
  const first = record.trimStart().replace(/^"/, '');
  const startsWithDate = DATE.test(first.slice(0, DATE_PREFIX_LEN)) && (DATE.exec(first)?.index ?? MISSING_DATE_INDEX) <= MAX_DATE_PREFIX_INDEX;
  return startsWithDate || /^(?:DEBIT|CREDIT)\b/.test(first);
}

function mergeQuotedRows(text: string): string[] {
  const records: string[] = [];
  for (const line of text.split('\n')) {
    const prev = records[records.length - 1];
    const shouldAppend = prev !== undefined && hasOddQuotes(prev) && prev.split('\n').length < MAX_JOINED_QUOTED_LINES && startsLikeRow(prev);
    if (shouldAppend) records[records.length - 1] = prev + '\n' + line;
    else records.push(line);
  }
  return records;
}

function shouldRedactRecord(line: string): boolean {
  if (hasOddQuotes(line) && startsLikeRow(line)) return true;
  return isBankLine(line.replace(/\n/g, ' '));
}

function redactBankLines(text: string): string {
  const out: string[] = [];
  for (const line of joinJsonObjects(mergeQuotedRows(text))) {
    if (!shouldRedactRecord(line)) {
      out.push(line);
    } else if (out[out.length - 1] !== ROW) {
      out.push(ROW);
    }
  }
  return out.join('\n');
}

const DATE_SHAPES = [/^\d{4}-\d{2}-\d{2}$/, /^\d{1,2}-\d{1,2}-\d{2,4}$/, /^\d{4} \d{2} \d{2}$/, /^\d{1,2} \d{1,2} \d{4}$/];

/** Join a pretty-printed JSON object (a line ending in `{` through its closing `}`) into one record, up to 50 lines. */
function isJsonCloseLine(s: string | undefined): boolean {
  return s !== undefined && /^\s*\}[,\s]*$/.test(s);
}

function findJsonClose(records: readonly string[], start: number): number {
  const line = records[start] ?? '';
  if (!/\{\s*$/.test(line) || line.includes('}')) return -1;
  const limit = Math.min(records.length, start + MAX_JOINED_JSON_LINES + 1);
  for (let j = start + 1; j < limit; j++) {
    if (isJsonCloseLine(records[j])) return j;
  }
  return -1;
}

function joinJsonObjects(records: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < records.length; i++) {
    const close = findJsonClose(records, i);
    if (close < 0) {
      out.push(records[i] ?? '');
      continue;
    }
    const slice = records.slice(i, close + 1);
    const piece = slice.join(' ');
    if (isBankLine(piece)) out.push(piece);
    else out.push(...slice);
    i = close;
  }
  return out;
}

/** A run of digits, possibly grouped by spaces or hyphens; dates stay. */
function redactNumberRun(match: string): string {
  if (match.replace(/\D/g, '').length < MIN_ACCOUNT_DIGITS) return match;
  if (DATE_SHAPES.some((re) => re.test(match))) return match;
  return ACCOUNT;
}

const BOOKS_EXT = /\.(?:sqlite3?|db)(?:-(?:wal|shm|journal))?(?![\w])/giy;
const PATH_STOP = /[\r\n"'<>,;|]/;

/**
 * Replace the folders of every path that ends in a books file (.sqlite, .sqlite3, .db) with a
 * marker, keeping the file name. A scan, not a regular expression over the whole path, so a long
 * run of slashes or spaces cannot make it slow.
 */
/** Where the spaces before index i start, if they sit between two separators of the path; otherwise -1. */
function startsNewPath(next: string): boolean {
  return /^[\\/~[]/.test(next) || /^[A-Za-z]:[\\/]/.test(next);
}

function isQuotedRelativePath(text: string, segStart: number, before: string): boolean {
  return segStart > 0 && /["']/.test(text[segStart - 1] ?? '') && before.trim() !== '';
}

function spaceBelongsToPath(text: string, segStart: number, i: number): number {
  let j = i - 1;
  while (j > segStart && /[ \t]/.test(text[j - 1] ?? '')) j -= 1;
  if (startsNewPath(text.slice(i, i + NEXT_TOKEN_SLICE_LEN))) return -1;
  const before = text.slice(segStart, j);
  if (before.includes('/') || before.includes('\\') || isQuotedRelativePath(text, segStart, before)) return j;
  return -1;
}

function walkPathStart(text: string, segStart: number, sepPos: number): number {
  let from = sepPos;
  let i = sepPos;
  while (i > segStart) {
    const ch = text[i - 1];
    if (ch !== ' ' && ch !== '\t') {
      i -= 1;
      from = i;
      continue;
    }
    const j = spaceBelongsToPath(text, segStart, i);
    if (j < 0) break;
    i = j;
  }
  return from;
}

function findSegmentStart(text: string, start: number, floor: number): number {
  let segStart = start;
  while (segStart > floor && !PATH_STOP.test(text.charAt(segStart - 1))) segStart -= 1;
  return segStart;
}

/** Replaces folder prefixes of SQLite/DB books paths with [REDACTED:books-path]. */
export function redactBooksPaths(text: string): string {
  let out = '';
  let copied = 0;
  let scanned = 0;
  const ext = /\.(?:sqlite3?|db)\b/gi;
  for (let m = ext.exec(text); m !== null; m = ext.exec(text)) {
    BOOKS_EXT.lastIndex = m.index;
    const full = BOOKS_EXT.exec(text);
    if (full === null || m.index < copied) continue;
    const end = m.index + full[0].length;
    const segStart = findSegmentStart(text, m.index, scanned);
    const segment = text.slice(segStart, m.index);
    const lastSep = Math.max(segment.lastIndexOf('/'), segment.lastIndexOf('\\'));
    if (lastSep < 0) { scanned = end; continue; }
    const from = walkPathStart(text, segStart, segStart + lastSep);
    out += text.slice(copied, from) + BOOKS + text.charAt(segStart + lastSep) + text.slice(segStart + lastSep + 1, end);
    copied = end;
    scanned = end;
  }
  return out + text.slice(copied);
}

type Rule = readonly [pattern: RegExp, replace: string | ((match: string, ...groups: string[]) => string)];

const FINANCIAL: readonly Rule[] = [
  [
    /(--books[ =]+)("[^"\r\n]*"|'[^'\r\n]*'|[^\s]+)/g,
    (_m: string, head: string, value: string): string => head + (/^["']?\[REDACTED:books-path\]/.test(value) ? value : BOOKS),
  ],
  // Labelled numbers: account, routing, card, IBAN, SSN, EIN, tax id, even when short.
  [
    /\b((?:account|acct|a\/c|routing|aba|card|iban|ssn|itin|ein|tin|tax[ _-]?id|member|customer|client)(?:[ _-]?(?:number|no\.?|num|#|id))?\s*(?:[:#=]|\bis\b|\bno\.?)?\s*)(["']?)([A-Z]{0,2}[\dX*x][\dX*x -]{2,40}\d)/gi,
    (_m: string, head: string, quote: string): string => head + quote + ACCOUNT,
  ],
  [/\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})?\b/g, ACCOUNT],
  [/(?<![\w*])[*xX]{2,}[ -]?\d{2,6}\b/g, ACCOUNT],
  [/(?<!\d[./-])(?<![\w.])\d[\d -]{4,}\d(?![./-]?\d)/g, redactNumberRun],
  // Amounts of money: with a currency sign or code, or written with cents.
  [/(?:[$€£]|\b(?:USD|EUR|GBP|CAD)\s?)\s?[-+(]?\d[\d,]*(?:\.\d+)?\)?/g, AMOUNT],
  [/(?<![\w.])[-+(]?(?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2}\)?-?(?![\w.])(?!\.\d)/g, AMOUNT],
  [/(?<![\w.])\d+(?:\.\d+)?\s?(?:USD|EUR|GBP|CAD|dollars)\b/g, AMOUNT],
];

/**
 * Remove financial details from text: whole bank-statement rows and headers,
 * account, routing, card, IBAN and tax-id numbers, amounts of money, and the
 * folders a books file sits in.
 *
 * @param text - Text already or about to be cleaned of keys and personal paths.
 * @returns The text with financial details replaced by markers.
 */
export function redactFinancial(text: string): string {
  // An attached books database can follow an --error message, so look for its header anywhere.
  const sqlite = /(?:^|\n)SQLite format 3\0/.exec(text) ?? /(?:^|\n)SQLite format 3$/.exec(text);
  if (sqlite !== null) text = text.slice(0, sqlite.index + (sqlite[0].startsWith('\n') ? 1 : 0)) + '[REDACTED:books-file]';
  let result = redactBooksPaths(redactBankLines(text));
  for (const [pattern, replace] of FINANCIAL) result = result.replace(pattern, replace as (m: string) => string);
  return result;
}
