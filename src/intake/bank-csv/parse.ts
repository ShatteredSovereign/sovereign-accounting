/**
 * Bank and card CSV files to rows of (line, date, description, signed cents), plus the checks.
 *
 * The parser is strict about money and lenient about layout. Any row whose date or amount it cannot
 * read with certainty is an error, and one error stops the whole file from producing proposals:
 * a statement with a silently missing row is worse than no proposals at all. Summary lines, blank
 * lines and balance-only lines are skipped and listed, never dropped quietly.
 */
import { decodeText, looksLikeFormula, readCsv, type CsvRecord } from '../../core/csv.ts';
import { SaError } from '../../core/errors.ts';
import { parseBankAmount } from './amount.ts';
import { runChecks, type BankChecks } from './checks.ts';
import { inferDateOrder, parseBankDate, type DateOrder } from './dates.ts';
import { detectProfile, type AmountRule, type Mapping } from './profiles.ts';
import { enrichFeedMemo, feedMemoSpec } from '../feed-layout.ts';
import { onchainCashCents } from '../onchain-ledger.ts';
import { realizationLotExternalId } from '../realization-feed.ts';
import { statementContentHash, statementTransactionId } from '../txn-id.ts';

/** Larger CSVs are stored as source documents but not parsed; split them first. */
export const MAX_CSV_BYTES = 20 * 1024 * 1024;
/** Most data rows one bank CSV may have; larger files are refused. */
export const MAX_CSV_ROWS = 50_000;
const MAX_LISTED = 100;

/** One transaction row read from a bank or card CSV. line is the physical line in the file, date is YYYY-MM-DD, and formulaLike marks text a spreadsheet could run as a formula. */
export interface BankRow {
  readonly line: number;
  readonly date: string;
  /** Transaction date (YYYY-MM-DD). Equals `date` when the file has only one date column. */
  readonly txnDate: string;
  /** Posting date (YYYY-MM-DD). Equals `date` when the file has only one date column. */
  readonly postDate: string;
  readonly description: string;
  /** Positive is money into the account, negative is money out. */
  readonly amountCents: bigint;
  readonly balanceCents: bigint | null;
  /** Text that appears verbatim on the cited line, for the core's quote check; null if none is safe. */
  readonly quote: string | null;
  readonly formulaLike: boolean;
  /** Issuer reference or deterministic content-hash id used for cross-file dedupe. */
  readonly transactionId: string;
  readonly contentHash: string;
  /** Raw type/action cell when the export has one; empty otherwise. */
  readonly typeText: string;
  /** External issuer id when the row carried one; null when identity is a content hash. */
  readonly externalId: string | null;
}

/** A note about one line of a CSV: a skipped line or a row-level error, with the reason. */
export interface RowNote {
  readonly line: number;
  readonly message: string;
}

/** Everything read from one bank or card CSV: the profile used, the date order and whether it was assumed, the rows, skipped lines, row errors, and the self-checks. */
export interface BankStatement {
  readonly profile: string;
  readonly label: string;
  readonly encoding: string;
  readonly headerLine: number | null;
  readonly dateOrder: DateOrder;
  readonly dateOrderAssumed: boolean;
  readonly assumptions: readonly string[];
  readonly rows: readonly BankRow[];
  readonly skipped: readonly RowNote[];
  readonly skippedCount: number;
  readonly errors: readonly RowNote[];
  readonly errorCount: number;
  readonly checks: BankChecks;
  /** True for 1099-B / 1099-DA tax-lot schedules that must not propose cash. */
  readonly realization: boolean;
}

/** Options for parseBankCsv: force a profile by id, and force the date order instead of inferring it. */
export interface ParseOptions {
  readonly profile?: string;
  readonly dateOrder?: DateOrder;
}

/** Parse a whole file. Throws SaError INVALID_INPUT when the file as a whole cannot be read
 *  (not text, malformed quoting, no recognisable header, too big). Row-level problems are returned. */
const BYTES_PER_MIB = 1024 * 1024;
const HEADER_RECORD_SLOP = 50;
const MAX_CSV_FIELDS = 100;
const MAX_CSV_FIELD_CHARS = 10_000;
const MAX_MEMO_CHARS = 500;

function resolveDateOrder(
  options: ParseOptions,
  mapping: Mapping,
  body: readonly CsvRecord[],
): { order: DateOrder; assumed: boolean } {
  if (options.dateOrder !== undefined) return { order: options.dateOrder, assumed: false };
  if (mapping.profile.order !== null) return { order: mapping.profile.order, assumed: false };
  const dateCol = col(mapping, mapping.profile.date);
  return inferDateOrder(body.map((r) => r.fields[dateCol] ?? ''));
}

function buildQuoteLines(decoded: { encoding: string; text: string }): readonly string[] | null {
  if (decoded.encoding !== 'utf-8' || /\r(?!\n)/u.test(decoded.text)) return null;
  return decoded.text.normalize('NFC').split(/\r?\n/u);
}

/** Parse a whole file. Throws SaError INVALID_INPUT when the file as a whole cannot be read
 *  (not text, malformed quoting, no recognisable header, too big). Row-level problems are returned. */
export function parseBankCsv(bytes: Uint8Array, options: ParseOptions = {}): BankStatement {
  if (bytes.length > MAX_CSV_BYTES) {
    throw new SaError('INVALID_INPUT', 'the CSV is larger than ' + String(MAX_CSV_BYTES / BYTES_PER_MIB) + ' MiB; split it into smaller files');
  }
  const decoded = decodeText(bytes);
  const records = readCsv(decoded.text, {
    limits: { maxRecords: MAX_CSV_ROWS + HEADER_RECORD_SLOP, maxFields: MAX_CSV_FIELDS, maxFieldChars: MAX_CSV_FIELD_CHARS },
  });
  const mapping = detectProfile(records, options.profile);
  const body = records.slice(mapping.headerIndex + 1);
  const quoteLines = buildQuoteLines(decoded);
  const order = resolveDateOrder(options, mapping, body);
  const out = new Collector();
  for (const rec of body) out.add(rec, () => toRow(rec, mapping, order.order, quoteLines));
  const assumptions = [...mapping.assumptions];
  if (order.assumed) {
    assumptions.push('every day in the file is 12 or less, so month/day/year was assumed; pass --date-format dmy if the bank is not American');
  }
  return {
    profile: mapping.profile.id,
    label: mapping.profile.label,
    encoding: decoded.encoding,
    headerLine: mapping.headerIndex < 0 ? null : (records[mapping.headerIndex]?.line ?? null),
    dateOrder: order.order,
    dateOrderAssumed: order.assumed,
    assumptions,
    rows: out.rows,
    skipped: out.skipped.slice(0, MAX_LISTED),
    skippedCount: out.skipped.length,
    errors: out.errors.slice(0, MAX_LISTED),
    errorCount: out.errors.length,
    checks: runChecks(out.rows),
    realization: mapping.profile.realization === true,
  };
}

type Outcome = BankRow | { readonly skip: string };

class Collector {
  readonly rows: BankRow[] = [];
  readonly skipped: RowNote[] = [];
  readonly errors: RowNote[] = [];
  add(rec: CsvRecord, convert: () => Outcome): void {
    try {
      const r = convert();
      if ('skip' in r) this.skipped.push({ line: rec.line, message: r.skip });
      else this.rows.push(r);
    } catch (err) {
      if (!(err instanceof SaError)) throw err;
      this.errors.push({ line: rec.line, message: err.message });
    }
  }
}

function col(m: Mapping, name: string): number {
  const i = m.columns.get(name);
  if (i === undefined) throw new SaError('INVALID_INPUT', 'the header has no "' + name + '" column');
  return i;
}

function cell(rec: CsvRecord, m: Mapping, name: string): string {
  const i = col(m, name);
  if (i >= rec.fields.length) {
    throw new SaError('INVALID_INPUT', 'the row has ' + String(rec.fields.length) + ' fields; the "' + name + '" column is number ' + String(i + 1));
  }
  return rec.fields[i] ?? '';
}

function optionalCell(rec: CsvRecord, m: Mapping, name: string | null): string {
  if (name === null || name === '' || !m.columns.has(name)) return '';
  return rec.fields[col(m, name)] ?? '';
}

function handleMissingAmount(balanceText: string, dateText: string): Outcome {
  if (balanceText.trim() !== '') return { skip: 'balance line with no amount' };
  if (dateText.trim() === '') return { skip: 'line with no date and no amount' };
  throw new SaError('INVALID_INPUT', 'no amount');
}

function rowDates(rec: CsvRecord, m: Mapping, order: DateOrder, dateText: string): { txnDate: string; postDate: string } {
  const postDate = parseOptionalDate(optionalCell(rec, m, m.profile.postDate ?? null), order) ?? parseBankDate(dateText, order);
  const txnDate = parseOptionalDate(optionalCell(rec, m, m.profile.txnDate ?? null), order) ?? postDate;
  return { txnDate, postDate };
}

function rowMemo(rec: CsvRecord, m: Mapping): { raw: string; description: string } {
  const raw = cleanText(optionalCell(rec, m, m.profile.description));
  const description = cleanText(enrichFeedMemo(raw, rec, m.profile.header, feedMemoSpec(m.profile.header)));
  return { raw, description };
}

function optionalRef(rec: CsvRecord, m: Mapping): string | null {
  const issuerRef = optionalCell(rec, m, m.profile.reference ?? null).trim();
  if (issuerRef === '') return null;
  if (m.profile.realization === true) return realizationLotExternalId(issuerRef, rec, m.profile.header);
  return issuerRef;
}

function parsedBalance(balanceText: string): bigint | null {
  return balanceText.trim() === '' ? null : parseBankAmount(balanceText);
}

function toRow(rec: CsvRecord, m: Mapping, order: DateOrder, quoteLines: readonly string[] | null): Outcome {
  if (rec.fields.every((f) => f.trim() === '')) return { skip: 'blank line' };
  const balanceText = optionalCell(rec, m, m.profile.balance);
  const amount = readAmount(rec, m, m.profile.amount);
  const dateText = cell(rec, m, m.profile.date);
  if (amount === null) return handleMissingAmount(balanceText, dateText);
  if (amount === 0n) return { skip: 'zero amount' };
  const memo = rowMemo(rec, m);
  const dates = rowDates(rec, m, order, dateText);
  const issuerRef = optionalRef(rec, m);
  return {
    line: rec.line,
    date: parseBankDate(dateText, order),
    txnDate: dates.txnDate,
    postDate: dates.postDate,
    description: memo.description,
    amountCents: amount,
    balanceCents: parsedBalance(balanceText),
    quote: quoteFor(memo.raw, rec.line, quoteLines),
    formulaLike: rec.fields.some((f) => looksLikeFormula(f) && parseOrNull(f) === null),
    transactionId: statementTransactionId({
      issuerRef, txnDate: dates.txnDate, postDate: dates.postDate, description: memo.description, amountCents: amount,
    }),
    contentHash: statementContentHash(dates.txnDate, dates.postDate, memo.description, amount),
    typeText: cleanText(optionalCell(rec, m, m.profile.type ?? null)),
    externalId: issuerRef,
  };
}

function parseOptionalDate(text: string, order: DateOrder): string | null {
  if (text.trim() === '') return null;
  return parseBankDate(text, order);
}

function isNonZero(v: bigint | null): boolean {
  return v !== null && v !== 0n;
}

function readSplitAmount(rec: CsvRecord, m: Mapping, rule: Extract<AmountRule, { kind: 'split' }>): bigint | null {
  const out = parseBankAmount(cell(rec, m, rule.out));
  const inn = parseBankAmount(cell(rec, m, rule.in));
  if (isNonZero(out) && isNonZero(inn)) {
    throw new SaError('INVALID_INPUT', 'both the money-out and money-in columns are filled');
  }
  return out === null && inn === null ? null : abs(inn ?? 0n) - abs(out ?? 0n);
}

function readTypedAmount(rec: CsvRecord, m: Mapping, rule: Extract<AmountRule, { kind: 'typed' }>): bigint | null {
  const a = parseBankAmount(cell(rec, m, rule.column));
  if (a === null) return null;
  const type = cell(rec, m, rule.type).trim().toLowerCase();
  if (rule.outWords.includes(type)) return -abs(a);
  if (rule.inWords.includes(type)) return abs(a);
  throw new SaError('INVALID_INPUT', 'unknown transaction type ' + JSON.stringify(type));
}

function readOnchainAmount(rec: CsvRecord, m: Mapping, rule: Extract<AmountRule, { kind: 'onchain' }>): bigint {
  return onchainCashCents(
    cell(rec, m, rule.action),
    optionalCell(rec, m, rule.principal),
    optionalCell(rec, m, rule.lpFee),
    optionalCell(rec, m, rule.gasFee),
  );
}

function readAmount(rec: CsvRecord, m: Mapping, rule: AmountRule): bigint | null {
  if (rule.kind === 'signed') return parseBankAmount(cell(rec, m, rule.column));
  if (rule.kind === 'split') return readSplitAmount(rec, m, rule);
  if (rule.kind === 'onchain') return readOnchainAmount(rec, m, rule);
  return readTypedAmount(rec, m, rule);
}

function abs(v: bigint): bigint {
  return v < 0n ? -v : v;
}

function parseOrNull(f: string): bigint | null {
  try {
    return parseBankAmount(f);
  } catch {
    return null;
  }
}

// eslint-disable-next-line no-control-regex -- removing control characters is the point
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]+/gu;

/** Descriptions become memos: control and direction-override characters become spaces, runs of
 *  space collapse, and the text is NFC-normalised and cut to the core's 500-character memo limit. */
export function cleanText(s: string): string {
  return s.normalize('NFC').replace(CONTROL, ' ').replace(/\s+/gu, ' ').trim().slice(0, MAX_MEMO_CHARS).trim();
}

/** The description is used as a citation quote only when it appears, byte for byte, on the line the
 *  record starts on, exactly as the core will look for it. Otherwise the citation has no quote. */
function quoteFor(description: string, line: number, lines: readonly string[] | null): string | null {
  if (lines === null || description === '') return null;
  return lines[line - 1]?.includes(description) === true ? description : null;
}
