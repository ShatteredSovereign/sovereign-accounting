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
function isBankLine(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed.length > 4000) return false;
  if (/\{\s*"/.test(trimmed) && /"(?:amount|date|description|memo|balance|payee)"\s*:/i.test(trimmed) && (DATE.test(trimmed) || MONEY.test(trimmed))) return true;
  const parts = bestFields(trimmed);
  if (parts.length < 3) return AMOUNT_ONLY.test(trimmed);
  if (MONEY.test(trimmed) && (DATE.test(trimmed) || csvLike(parts) || parts.some((p) => p.trim().startsWith('"')))) return true;
  const words = new Set((trimmed.match(HEADER_WORD) ?? []).map((w) => w.toLowerCase()));
  const numeric = parts.filter((p) => /\d/.test(p)).length;
  return words.size >= 2 && numeric <= 1 && csvLike(parts);
}

/** Replace each bank-statement line with a marker, collapsing runs of them into one. */
/** A record that begins with a date or a short uppercase marker such as DEBIT, as statement rows do. */
function startsLikeRow(record: string): boolean {
  const first = record.trimStart().replace(/^"/, '');
  return DATE.test(first.slice(0, 20)) && (DATE.exec(first)?.index ?? 99) <= 8 || /^(?:DEBIT|CREDIT)\b/.test(first);
}

function redactBankLines(text: string): string {
  const out: string[] = [];
  // A quoted field can hold a line break; such a record is judged, and redacted, as one piece.
  const records: string[] = [];
  for (const line of text.split('\n')) {
    const previous = records[records.length - 1];
    if (previous !== undefined && (previous.match(/"/g) ?? []).length % 2 === 1 && previous.split('\n').length < 200 && startsLikeRow(previous)) records[records.length - 1] = previous + '\n' + line;
    else records.push(line);
  }
  const joined = joinJsonObjects(records);
  for (const line of joined) {
    // A statement record whose quoted field never closes (or runs past the join limit) is hidden rather than shown.
    const unclosedRow = (line.match(/"/g) ?? []).length % 2 === 1 && startsLikeRow(line);
    if (unclosedRow || isBankLine(line.replace(/\n/g, ' '))) {
      if (out[out.length - 1] !== ROW) out.push(ROW);
    } else {
      out.push(line);
    }
  }
  return out.join('\n');
}

const DATE_SHAPES = [/^\d{4}-\d{2}-\d{2}$/, /^\d{1,2}-\d{1,2}-\d{2,4}$/, /^\d{4} \d{2} \d{2}$/, /^\d{1,2} \d{1,2} \d{4}$/];

/** Join a pretty-printed JSON object (a line ending in `{` through its closing `}`) into one record, up to 50 lines. */
function joinJsonObjects(records: readonly string[]): string[] {
  const out: string[] = [];
  const closes = (s: string): boolean => /^\s*\}[,\s]*$/.test(s);
  for (let i = 0; i < records.length; i++) {
    const line = records[i] as string;
    if (/\{\s*$/.test(line) && !line.includes('}')) {
      let j = i + 1;
      while (j < records.length && j - i <= 50 && !closes(records[j] as string)) j += 1;
      if (j < records.length && closes(records[j] as string)) {
        const piece = records.slice(i, j + 1).join(' ');
        if (isBankLine(piece)) out.push(piece);
        else out.push(...records.slice(i, j + 1));
        i = j;
        continue;
      }
    }
    out.push(line);
  }
  return out;
}

/** A run of digits, possibly grouped by spaces or hyphens; dates stay. */
function redactNumberRun(match: string): string {
  if (match.replace(/\D/g, '').length < 6) return match;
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
function spaceBelongsToPath(text: string, segStart: number, i: number): number {
  let j = i - 1;
  while (j > segStart && /[ \t]/.test(text[j - 1] ?? '')) j -= 1;
  const before = text.slice(segStart, j);
  // A token that starts with a separator, ~ or a drive letter begins a new path, so the spaces before it end this path.
  const next = text.slice(i, i + 3);
  if (/^[\\/~[]/.test(next) || /^[A-Za-z]:[\\/]/.test(next)) return -1;
  if (before.includes('/') || before.includes('\\')) return j;
  // Inside quotes, a relative path such as "Acme Corp/books.sqlite" starts right after the quote.
  const quoted = segStart > 0 && /["']/.test(text[segStart - 1] ?? '');
  return quoted && before.trim() !== '' ? j : -1;
}

export function redactBooksPaths(text: string): string {
  let out = '';
  let copied = 0;
  // Where the backward scan may start: moves past every file name seen, replaced or not.
  let scanned = 0;
  const ext = /\.(?:sqlite3?|db)\b/gi;
  for (let m = ext.exec(text); m !== null; m = ext.exec(text)) {
    BOOKS_EXT.lastIndex = m.index;
    const full = BOOKS_EXT.exec(text);
    if (full === null || m.index < copied) continue;
    const end = m.index + full[0].length;
    // The line segment (between quotes or line breaks) that holds this file name.
    let segStart = m.index;
    while (segStart > scanned && !PATH_STOP.test(text.charAt(segStart - 1))) segStart -= 1;
    const segment = text.slice(segStart, m.index);
    const lastSep = Math.max(segment.lastIndexOf('/'), segment.lastIndexOf('\\'));
    if (lastSep < 0) {
      scanned = end;
      continue;
    }
    // Walk left over folders. A space belongs to the path only when a separator lies on both sides of it.
    let from = segStart + lastSep;
    let i = segStart + lastSep;
    while (i > segStart) {
      const ch = text[i - 1];
      if (ch === ' ' || ch === '\t') {
        const j = spaceBelongsToPath(text, segStart, i);
        if (j < 0) break;
        i = j;
        continue;
      }
      i -= 1;
      from = i;
    }
    const sep = text.charAt(segStart + lastSep);
    out += text.slice(copied, from) + BOOKS + sep + text.slice(segStart + lastSep + 1, end);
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
