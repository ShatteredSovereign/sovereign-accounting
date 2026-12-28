/**
 * Brokerage and crypto CSV layouts that are not bank statements. Amounts still
 * become integer cents; quantity stays in the memo so a coin size never posts
 * as dollars.
 */
import { normalizeCsvHeader, type CsvRecord } from '../core/csv.ts';

/** Extra columns copied into a review memo for brokerage and crypto rows. */
export interface FeedMemoSpec {
  readonly kind: 'brokerage' | 'crypto';
  readonly columns: readonly string[];
}

const BROKERAGE_MARKERS = [
  'symbol', 'quantity', 'qty', 'price', 'price usd', 'action', 'side',
] as const;
const CRYPTO_MARKERS = [
  'tx hash', 'transaction hash', 'token', 'usd value', 'fiat value', 'fee usd',
  'net usd cash change', 'digital asset', 'spot price usd',
] as const;
const MEMO_COLUMNS = [
  'action', 'side', 'type', 'txn type', 'symbol', 'asset', 'digital asset', 'token',
  'quantity', 'qty', 'units sold', 'price', 'price usd', 'spot price usd',
  'tx hash', 'transaction hash', 'fee usd', 'usd value', 'fiat value',
  'notes', 'cost basis box 1e', 'cost basis box 1g', 'wash sale disallowed box 1g',
  'date acquired', 'term', 'holding period',
] as const;
const CRYPTO_CASH_COLUMNS = [
  'net usd cash change', 'usd value', 'fiat value', 'amount', 'net amount', 'total',
  'net proceeds box 1f',
] as const;
const BROKERAGE_CASH_COLUMNS = [
  'net cash change usd', 'amount', 'net amount', 'total', 'usd value', 'fiat value',
  'proceeds box 1d',
] as const;

function hasAny(names: readonly string[], markers: readonly string[]): boolean {
  return markers.some((m) => names.includes(m));
}

function looksLike1099BHeaders(names: readonly string[]): boolean {
  return names.includes('sale txn id') && names.includes('date sold') && names.includes('proceeds box 1d');
}

function looksLike1099DaHeaders(names: readonly string[]): boolean {
  return names.includes('sale txn id') && names.includes('date sold') && names.includes('net proceeds box 1f');
}

/** True when headers look like a brokerage trade, dividend, cash export, or 1099-B. */
export function looksLikeBrokerageHeaders(names: readonly string[]): boolean {
  if (looksLike1099BHeaders(names)) return true;
  const trade = names.includes('trade date') || names.includes('symbol') || names.includes('asset');
  return trade && hasAny(names, BROKERAGE_MARKERS);
}

/** True when headers look like an on-chain, crypto cash, or 1099-DA export. */
export function looksLikeCryptoHeaders(names: readonly string[]): boolean {
  if (looksLike1099DaHeaders(names)) return true;
  return hasAny(names, CRYPTO_MARKERS) || (names.includes('timestamp') && (names.includes('asset') || names.includes('token')));
}

function firstPresent(names: readonly string[], options: readonly string[]): string | null {
  return options.find((c) => names.includes(c)) ?? null;
}

/** Preferred cash-amount column for a brokerage or crypto header row. */
export function feedAmountColumn(names: readonly string[]): string | null {
  if (looksLikeCryptoHeaders(names)) return firstPresent(names, CRYPTO_CASH_COLUMNS);
  if (looksLikeBrokerageHeaders(names)) return firstPresent(names, BROKERAGE_CASH_COLUMNS);
  return firstPresent(names, ['net cash change usd', 'net usd cash change']);
}

/** Memo columns present on a brokerage or crypto header, or null for a bank CSV. */
export function feedMemoSpec(fields: readonly string[]): FeedMemoSpec | null {
  const names = fields.map(normalizeCsvHeader);
  if (looksLikeCryptoHeaders(names)) {
    return { kind: 'crypto', columns: MEMO_COLUMNS.filter((c) => names.includes(c)) };
  }
  if (looksLikeBrokerageHeaders(names)) {
    return { kind: 'brokerage', columns: MEMO_COLUMNS.filter((c) => names.includes(c)) };
  }
  return null;
}

function cellByHeader(rec: CsvRecord, header: readonly string[], name: string): string {
  const i = header.findIndex((h) => normalizeCsvHeader(h) === name);
  if (i < 0) return '';
  return (rec.fields[i] ?? '').trim();
}

/** Builds a review memo from the bank description plus trade or chain metadata. */
export function enrichFeedMemo(
  description: string,
  rec: CsvRecord,
  headerFields: readonly string[],
  spec: FeedMemoSpec | null,
): string {
  if (spec === null) return description;
  const bits: string[] = [];
  if (description !== '') bits.push(description);
  for (const col of spec.columns) {
    const value = cellByHeader(rec, headerFields, col);
    if (value === '') continue;
    bits.push(`${col} ${value}`);
  }
  if (bits.length === 0) return spec.kind === 'crypto' ? 'crypto activity' : 'brokerage activity';
  return bits.join('; ');
}
