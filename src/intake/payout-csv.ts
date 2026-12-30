/**
 * Processor and marketplace payout CSVs (gross, refunds, fees, optional tax, net).
 * Columns are matched by header name, not by a vendor product name, so any export
 * with those roles can be taken in. Amounts stay integer cents.
 */
import { decodeText, normalizeCsvHeader, readCsv, type CsvRecord } from '../core/csv.ts';
import { fail } from '../core/errors.ts';
import { parseBankAmount } from './bank-csv/amount.ts';
import { parseBankDate } from './bank-csv/dates.ts';

const MAX_PAYOUT_ROWS = 20_000;

/** One payout settlement row after header mapping. */
export interface PayoutRow {
  readonly line: number;
  readonly id: string;
  readonly date: string;
  readonly grossCents: bigint;
  readonly refundCents: bigint;
  readonly feeCents: bigint;
  readonly taxCollectedCents: bigint;
  readonly taxInNetDeposit: boolean;
  readonly chargebackCents: bigint;
  readonly netCents: bigint;
  readonly memo: string;
}

/** Parsed payout file with identity-check notes. */
export interface PayoutStatement {
  readonly rows: readonly PayoutRow[];
  readonly assumptions: readonly string[];
}

interface ColumnMap {
  readonly id: number;
  readonly date: number;
  readonly gross: number;
  readonly refund: number;
  readonly fee: number;
  readonly tax: number;
  readonly chargeback: number;
  readonly net: number;
}

function headerIndex(names: readonly string[], pred: (n: string) => boolean): number {
  return names.findIndex(pred);
}

function requireCol(idx: number, label: string): number {
  if (idx < 0) fail('INVALID_INPUT', `payout CSV is missing a ${label} column`);
  return idx;
}

function mapColumns(names: readonly string[]): ColumnMap {
  const id = headerIndex(names, (n) => n === 'payout id' || n === 'id' || n.endsWith(' payout id'));
  const date = headerIndex(names, (n) => n.includes('date'));
  const gross = headerIndex(names, (n) => n.includes('gross'));
  const refund = headerIndex(names, (n) => n.includes('refund') || n.includes('cancellation'));
  const fee = headerIndex(names, (n) => n.includes('fee'));
  const tax = headerIndex(names, (n) => n.includes('tax') && !n.includes('fee'));
  const chargeback = headerIndex(names, (n) => n.includes('chargeback'));
  const net = headerIndex(names, (n) => n.startsWith('net ') || n.includes('net bank') || n.includes('net deposit') || n.includes('net payout') || n === 'net');
  return {
    id: requireCol(id, 'payout id'),
    date: requireCol(date, 'date'),
    gross: requireCol(gross, 'gross'),
    refund: refund,
    fee: requireCol(fee, 'fee'),
    tax,
    chargeback,
    net: requireCol(net, 'net deposit'),
  };
}

function cell(rec: CsvRecord, idx: number): string {
  if (idx < 0) return '';
  return (rec.fields[idx] ?? '').trim();
}

function centsOrZero(raw: string, label: string): bigint {
  if (raw === '') return 0n;
  const parsed = parseBankAmount(raw);
  if (parsed === null) fail('INVALID_INPUT', `${label} is empty`);
  return parsed < 0n ? -parsed : parsed;
}

function signedNet(raw: string): bigint {
  const parsed = parseBankAmount(raw);
  if (parsed === null) fail('INVALID_INPUT', 'net deposit is empty');
  return parsed;
}

function taxInNet(gross: bigint, refund: bigint, fee: bigint, tax: bigint, chargeback: bigint, net: bigint): boolean {
  const withoutTax = gross - refund - fee - chargeback;
  const withTax = withoutTax + tax;
  if (tax === 0n) return false;
  if (withTax === net) return true;
  if (withoutTax === net) return false;
  fail('UNBALANCED', `payout does not tie: gross-refunds-fees=${withoutTax.toString()} or plus tax=${withTax.toString()}, net=${net.toString()}`);
}

function parseRow(rec: CsvRecord, cols: ColumnMap): PayoutRow {
  const dateRaw = cell(rec, cols.date);
  let date = '';
  try {
    date = parseBankDate(dateRaw, 'ymd');
  } catch {
    try { date = parseBankDate(dateRaw, 'mdy'); }
    catch { fail('INVALID_INPUT', `payout line ${String(rec.line)} has an unreadable date`); }
  }
  const gross = centsOrZero(cell(rec, cols.gross), 'gross');
  const refund = centsOrZero(cell(rec, cols.refund), 'refunds');
  const fee = centsOrZero(cell(rec, cols.fee), 'fees');
  const tax = centsOrZero(cell(rec, cols.tax), 'tax');
  const chargeback = centsOrZero(cell(rec, cols.chargeback), 'chargebacks');
  const net = signedNet(cell(rec, cols.net));
  const inNet = taxInNet(gross, refund, fee, tax, chargeback, net);
  const id = cell(rec, cols.id) || `line-${String(rec.line)}`;
  return {
    line: rec.line,
    id,
    date,
    grossCents: gross,
    refundCents: refund,
    feeCents: fee,
    taxCollectedCents: tax,
    taxInNetDeposit: inNet,
    chargebackCents: chargeback,
    netCents: net,
    memo: `Payout ${id}`,
  };
}

/** True when CSV headers look like a processor or marketplace payout summary. */
export function looksLikePayoutCsv(bytes: Buffer): boolean {
  try {
    const text = decodeText(bytes).text;
    const headerLine = text.split(/\r?\n/u).find((line) => line.trim() !== '') ?? '';
    const records = readCsv(`${headerLine}\n`, { limits: { maxRecords: 2, maxFields: 80, maxFieldChars: 2000 } });
    const header = records[0];
    if (header === undefined) return false;
    const names = header.fields.map(normalizeCsvHeader);
    return names.some((n) => n.includes('gross')) && names.some((n) => n.includes('fee')) && names.some((n) => n.includes('net'));
  } catch {
    // intentional-fallback: a file whose headers cannot be read is not treated as a payout CSV
    return false;
  }
}

/** Parse a payout CSV. One bad amount or a broken gross-to-net identity refuses the file. */
export function parsePayoutCsv(bytes: Buffer): PayoutStatement {
  const records = readCsv(decodeText(bytes).text);
  if (records.length < 2) fail('INVALID_INPUT', 'payout CSV must include a header and at least one row');
  const header = records[0];
  if (header === undefined) fail('INVALID_INPUT', 'payout CSV has no header');
  const cols = mapColumns(header.fields.map(normalizeCsvHeader));
  const rows: PayoutRow[] = [];
  for (const rec of records.slice(1)) {
    if (rec.fields.every((f) => f.trim() === '')) continue;
    if (rows.length >= MAX_PAYOUT_ROWS) fail('INVALID_INPUT', 'payout CSV has too many rows');
    rows.push(parseRow(rec, cols));
  }
  if (rows.length === 0) fail('INVALID_INPUT', 'payout CSV has no data rows');
  const taxNote = rows.some((r) => r.taxCollectedCents > 0n && r.taxInNetDeposit)
    ? 'tax collected is included in the net deposit and posts to a liability'
    : rows.some((r) => r.taxCollectedCents > 0n)
      ? 'tax collected was remitted by the platform and is not part of the net deposit'
      : 'no tax column was present';
  return { rows, assumptions: ['payout CSV mapped by header names (gross, refunds, fees, net)', taxNote] };
}
