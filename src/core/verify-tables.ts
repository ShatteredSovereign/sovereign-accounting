/**
 * Row-by-row domain table comparison for Books verification.
 * Compares live SQLite domain tables against a journal-replayed scratch database.
 */
import { canonicalize, type Json } from './canonical.ts';
import { toHex } from './hash.ts';
import { DOMAIN_TABLES, PRIMARY_KEYS, type DomainTable } from './schema.ts';
import type { Row, Store } from './store.ts';

/** Sink for table-comparison findings. */
export interface FindingSink {
  add(p: { readonly code: string; readonly ref?: string; readonly message: string }): void;
}

function rowKey(row: Row, keys: readonly string[]): (bigint | string)[] {
  return keys.map((k) => {
    const v = row[k];
    return typeof v === 'bigint' ? v : String(v);
  });
}

function compareKeys(a: (bigint | string)[], b: (bigint | string)[]): number {
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x === undefined || y === undefined || x === y) continue;
    return x < y ? -1 : 1;
  }
  return 0;
}

function rowText(row: Row): string {
  // Null prototype: a column literally named "__proto__" must stay an own key instead of
  // replacing the prototype or being dropped, so row comparison still sees it (FM-014).
  const out: Record<string, Json> = Object.create(null) as Record<string, Json>;
  for (const [k, v] of Object.entries(row)) {
    out[k] = v instanceof Uint8Array ? toHex(v) : typeof v === 'bigint' ? v.toString() : v;
  }
  return canonicalize(out);
}

function openTableCursor(store: Store, table: DomainTable, keys: readonly string[]): Iterator<Row> {
  const stmt = store.db.prepare(`SELECT * FROM ${table} ORDER BY ${keys.join(', ')}`);
  stmt.setReadBigInts(true);
  return stmt.iterate() as Iterator<Row>;
}

function compareRowPair(ra: IteratorResult<Row>, rb: IteratorResult<Row>, keys: readonly string[]): number {
  if (ra.done === true) return 1;
  if (rb.done === true) return -1;
  return compareKeys(rowKey(ra.value, keys), rowKey(rb.value, keys));
}

function stepTableCompare(
  table: DomainTable,
  keys: readonly string[],
  pair: { ra: IteratorResult<Row>; rb: IteratorResult<Row> },
  f: FindingSink,
): 'advanceA' | 'advanceB' | 'advanceBoth' {
  const label = (r: Row): string => `${table}(${rowKey(r, keys).join(', ')})`;
  const c = compareRowPair(pair.ra, pair.rb, keys);
  if (c < 0 && pair.ra.done !== true) {
    f.add({ code: 'ROW_NOT_IN_JOURNAL', ref: label(pair.ra.value), message: `${label(pair.ra.value)} exists but no journal event created it` });
    return 'advanceA';
  }
  if (c > 0 && pair.rb.done !== true) {
    f.add({ code: 'ROW_MISSING', ref: label(pair.rb.value), message: `${label(pair.rb.value)} is in the journal but missing from the table (deleted?)` });
    return 'advanceB';
  }
  if (pair.ra.done !== true && pair.rb.done !== true && rowText(pair.ra.value) !== rowText(pair.rb.value)) {
    f.add({ code: 'ROW_CHANGED', ref: label(pair.ra.value), message: `${label(pair.ra.value)} differs from what its journal event recorded (edited?)` });
  }
  return 'advanceBoth';
}

/** Compares every row of one domain table between the live store and the replayed scratch store. */
export function compareTable(live: Store, scratch: Store, table: DomainTable, f: FindingSink): void {
  const keys = PRIMARY_KEYS[table];
  const ia = openTableCursor(live, table, keys);
  const ib = openTableCursor(scratch, table, keys);
  let ra = ia.next();
  let rb = ib.next();
  while (ra.done !== true || rb.done !== true) {
    const action = stepTableCompare(table, keys, { ra, rb }, f);
    if (action !== 'advanceB') ra = ia.next();
    if (action !== 'advanceA') rb = ib.next();
  }
}

/** Compares every domain table between the live store and the replayed scratch store. */
export function compareAllDomainTables(live: Store, replay: Store, f: FindingSink): void {
  for (const table of DOMAIN_TABLES) compareTable(live, replay, table, f);
}
