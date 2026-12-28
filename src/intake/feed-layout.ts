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

const BROKERAGE_MARKERS = ['symbol', 'quantity', 'qty', 'price', 'action', 'side'] as const;
const CRYPTO_MARKERS = ['tx hash', 'transaction hash', 'token', 'usd value', 'fiat value', 'fee usd'] as const;
const MEMO_COLUMNS = [
  'action', 'side', 'type', 'symbol', 'asset', 'token', 'quantity', 'qty', 'price',
  'tx hash', 'transaction hash', 'fee usd', 'usd value', 'fiat value',
] as const;

function hasAny(names: readonly string[], markers: readonly string[]): boolean {
  return markers.some((m) => names.includes(m));
}

/** True when headers look like a brokerage trade, dividend, or cash export. */
export function looksLikeBrokerageHeaders(names: readonly string[]): boolean {
  const trade = names.includes('trade date') || names.includes('symbol') || names.includes('asset');
  return trade && hasAny(names, BROKERAGE_MARKERS);
}

/** True when headers look like an on-chain or crypto cash export. */
export function looksLikeCryptoHeaders(names: readonly string[]): boolean {
  return hasAny(names, CRYPTO_MARKERS) || (names.includes('timestamp') && (names.includes('asset') || names.includes('token')));
}

/** Preferred cash-amount column for a brokerage or crypto header row. */
export function feedAmountColumn(names: readonly string[]): string | null {
  if (looksLikeCryptoHeaders(names)) {
    return ['usd value', 'fiat value', 'amount', 'net amount', 'total'].find((c) => names.includes(c)) ?? null;
  }
  if (looksLikeBrokerageHeaders(names)) {
    return ['amount', 'net amount', 'total', 'usd value', 'fiat value'].find((c) => names.includes(c)) ?? null;
  }
  return null;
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
