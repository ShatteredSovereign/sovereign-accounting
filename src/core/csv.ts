/**
 * A small RFC 4180 CSV reader and a CSV writer that cannot be turned into a spreadsheet formula.
 *
 * Reading: quoted fields, doubled quotes, delimiters and line breaks inside quotes, CRLF, LF or a
 * lone CR, and a leading byte-order mark. Every record keeps the physical line it started on, so an
 * extracted row can cite "source, line N" and a person can find it in the original file. The reader
 * is one linear pass with hard limits, so a hostile or giant file costs bounded time and memory.
 *
 * Writing: any cell that a spreadsheet would read as a formula (it starts with = + - @, a tab or a
 * line break, possibly after spaces) is prefixed with an apostrophe, the OWASP "CSV injection"
 * defence. Plain numbers such as -12.50 are left alone so amounts stay numeric.
 */
import { fail } from './errors.ts';

/** One CSV record: the 1-based physical line it starts on and its fields as read. */
export interface CsvRecord {
  /** 1-based physical line the record starts on (CRLF, LF and a lone CR each end a line). */
  readonly line: number;
  readonly fields: readonly string[];
}

/** Upper bounds enforced while parsing untrusted CSV text. */
export interface CsvLimits {
  readonly maxRecords: number;
  readonly maxFields: number;
  readonly maxFieldChars: number;
}

export const DEFAULT_CSV_LIMITS: CsvLimits = { maxRecords: 200_000, maxFields: 200, maxFieldChars: 20_000 };

/**
 * Canonical CSV header key: strip BOM and a leading `*`, trim, lowercase, turn `_`/`-` into
 * spaces, and collapse runs of whitespace so `account_code`, `account-code`, and `account code`
 * all match the same alias.
 */
export function normalizeCsvHeader(cell: string): string {
  return cell.replace(/^\uFEFF/u, '').replace(/^\*/, '').trim().toLowerCase().replace(/[_-]+/gu, ' ').replace(/\s+/gu, ' ').trim();
}

/** Decoded UTF-8/UTF-16/Latin-1 text and detected character encoding. */
export interface DecodedText {
  readonly text: string;
  readonly encoding: 'utf-8' | 'utf-16le' | 'windows-1252';
  readonly bom: boolean;
}

/**
 * Bytes to text. UTF-8 (with or without a BOM) and UTF-16LE with a BOM are read as such; bytes that
 * are not valid UTF-8 are read as Windows-1252, which is what older bank exports use. A NUL byte
 * means the file is not text at all, and is refused rather than guessed at.
 */
export function decodeText(bytes: Uint8Array): DecodedText {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: refuseNul(new TextDecoder('utf-16le').decode(bytes.subarray(2))), encoding: 'utf-16le', bom: true };
  }
  const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  const body = bom ? bytes.subarray(3) : bytes;
  if (body.includes(0)) fail('INVALID_INPUT', 'the file contains NUL bytes; it is not a text CSV');
  try {
    return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body), encoding: 'utf-8', bom };
  } catch {
    return { text: new TextDecoder('windows-1252').decode(body), encoding: 'windows-1252', bom };
  }
}

function refuseNul(text: string): string {
  if (text.includes('\u0000')) fail('INVALID_INPUT', 'the file contains NUL characters; it is not a text CSV');
  return text;
}

const QUOTE = 34;
const CR = 13;
const LF = 10;

/** Parse CSV text into records. Blank lines are returned as records with one empty field, so line
 *  numbers stay honest; callers decide what a blank record means. */
export function readCsv(text: string, options: { delimiter?: string; limits?: CsvLimits } = {}): CsvRecord[] {
  const delim = (options.delimiter ?? ',').charCodeAt(0);
  const limits = options.limits ?? DEFAULT_CSV_LIMITS;
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  return new Reader(src, delim, limits).run();
}

class Reader {
  private readonly records: CsvRecord[] = [];
  private fields: string[] = [];
  private line = 1;
  private recordLine = 1;
  private i = 0;

  private readonly s: string;
  private readonly delim: number;
  private readonly limits: CsvLimits;

  constructor(s: string, delim: number, limits: CsvLimits) {
    this.s = s;
    this.delim = delim;
    this.limits = limits;
  }

  run(): CsvRecord[] {
    const n = this.s.length;
    if (n === 0) return [];
    while (this.i < n) this.readNextField(n);
    if (this.fields.length > 0) this.flush();
    return this.records;
  }

  private readNextField(n: number): void {
    const field = this.s.charCodeAt(this.i) === QUOTE ? this.quoted() : this.plain();
    this.push(field);
    if (this.i >= n) return;
    if (this.s.charCodeAt(this.i) === this.delim) {
      this.i++;
      if (this.i >= n) this.push('');
      return;
    }
    this.endRecord();
  }

  /** A field that does not start with a quote runs to the next delimiter or line break. A quote
   *  inside it is kept as a literal character, which is how spreadsheets read such files. */
  private plain(): string {
    const start = this.i;
    const n = this.s.length;
    while (this.i < n) {
      const c = this.s.charCodeAt(this.i);
      if (c === this.delim || c === CR || c === LF) break;
      this.i++;
    }
    return this.checkLength(this.s.slice(start, this.i));
  }

  private countLineBreak(c: number): void {
    if (c === LF || (c === CR && this.s.charCodeAt(this.i + 1) !== LF)) this.line++;
  }

  private assertAfterClosingQuote(n: number): void {
    if (this.i >= n) return;
    const next = this.s.charCodeAt(this.i);
    if (next !== this.delim && next !== CR && next !== LF) {
      fail('INVALID_INPUT', 'line ' + String(this.line) + ': unexpected text after a closing quote');
    }
  }

  private consumeQuote(chunk: number, parts: string[]): boolean {
    parts.push(this.s.slice(chunk, this.i));
    const escaped = this.s.charCodeAt(this.i + 1) === QUOTE;
    if (escaped) parts.push('"');
    this.i += escaped ? 2 : 1;
    return escaped;
  }

  private readQuotedChunk(startLine: number, parts: string[]): boolean {
    const n = this.s.length;
    const chunk = this.i;
    while (this.i < n) {
      const c = this.s.charCodeAt(this.i);
      if (c === QUOTE) return this.consumeQuote(chunk, parts);
      this.countLineBreak(c);
      this.i++;
      if (this.i - chunk > this.limits.maxFieldChars) this.tooLong();
    }
    fail('INVALID_INPUT', 'line ' + String(startLine) + ': a quoted field is never closed');
  }

  private quoted(): string {
    const startLine = this.line;
    const parts: string[] = [];
    this.i++;
    while (this.readQuotedChunk(startLine, parts)) { /* continue reading escaped quote */ }
    this.assertAfterClosingQuote(this.s.length);
    return this.checkLength(parts.join(''));
  }

  private checkLength(field: string): string {
    if (field.length > this.limits.maxFieldChars) this.tooLong();
    return field;
  }

  private tooLong(): never {
    return fail('INVALID_INPUT', 'line ' + String(this.recordLine) + ': a field is longer than ' + String(this.limits.maxFieldChars) + ' characters');
  }

  private push(field: string): void {
    this.fields.push(field);
    if (this.fields.length > this.limits.maxFields) {
      fail('INVALID_INPUT', 'line ' + String(this.recordLine) + ': more than ' + String(this.limits.maxFields) + ' fields in one record');
    }
  }

  private endRecord(): void {
    const c = this.s.charCodeAt(this.i);
    this.i += c === CR && this.s.charCodeAt(this.i + 1) === LF ? 2 : 1;
    this.flush();
    this.line++;
    this.recordLine = this.line;
  }

  private flush(): void {
    this.records.push({ line: this.recordLine, fields: this.fields });
    this.fields = [];
    if (this.records.length > this.limits.maxRecords) {
      fail('INVALID_INPUT', 'more than ' + String(this.limits.maxRecords) + ' records; split the file');
    }
  }
}

const NUMBER = /^-?[0-9]+(\.[0-9]+)?$/;
const FORMULA_START = /^[\s]*[=+\-@\t\r\n]/u;

/** True when a spreadsheet could read this text as a formula. Plain numbers are not formulas. */
export function looksLikeFormula(value: string): boolean {
  return !NUMBER.test(value) && FORMULA_START.test(value);
}

/** One CSV cell: neutralised if it could run as a formula, quoted when it needs to be. */
export function csvCell(value: string): string {
  const safe = looksLikeFormula(value) ? "'" + value : value;
  return /[",\r\n]/.test(safe) || safe !== safe.trim() ? '"' + safe.replaceAll('"', '""') + '"' : safe;
}

/** Rows to CSV text with CRLF line endings, as RFC 4180 specifies. */
export function toCsv(rows: readonly (readonly string[])[]): string {
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
