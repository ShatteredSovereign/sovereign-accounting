/**
 * Cross-file statement dedupe. Overlapping monthly or multi-year statements
 * share transaction_id values (or a content hash when the issuer printed none),
 * so the second file does not propose the same row twice. Distinct external ids
 * keep look-alike same-day rows; identical content without an id uses an
 * occurrence index so two coffees on one day both survive.
 */
import type { Books } from '../core/books.ts';
import type { Json } from '../core/canonical.ts';

/** Minimal identity carried by an ingested statement row. */
export interface DedupableRow {
  readonly transactionId: string;
  readonly contentHash: string;
  readonly externalId?: string | null;
}

function pushStringIds(value: unknown, out: string[]): void {
  if (!Array.isArray(value)) return;
  for (const id of value) {
    if (typeof id === 'string' && id !== '') out.push(id);
  }
}

function idsFromChecks(checks: Json): { readonly ids: string[]; readonly bankAccount: string | null } {
  if (checks === null || typeof checks !== 'object' || Array.isArray(checks)) return { ids: [], bankAccount: null };
  const rec = checks as {
    readonly transactionIds?: unknown;
    readonly contentHashes?: unknown;
    readonly dedupeKeys?: unknown;
    readonly bankAccount?: unknown;
  };
  const ids: string[] = [];
  pushStringIds(rec.transactionIds, ids);
  pushStringIds(rec.contentHashes, ids);
  pushStringIds(rec.dedupeKeys, ids);
  const bankAccount = typeof rec.bankAccount === 'string' && rec.bankAccount.trim() !== '' ? rec.bankAccount.trim() : null;
  return { ids, bankAccount };
}

/** True when the row carries a non-empty issuer transaction id. */
export function rowHasExternalId(row: DedupableRow): boolean {
  if (row.externalId !== undefined && row.externalId !== null && row.externalId.trim() !== '') return true;
  return row.transactionId.startsWith('ref:');
}

function externalKey(row: DedupableRow): string {
  if (row.externalId !== undefined && row.externalId !== null && row.externalId.trim() !== '') {
    return `ref:${row.externalId.trim()}`;
  }
  return row.transactionId;
}

function extractionMatchesAccount(recorded: string | null, account: string | undefined): boolean {
  if (account === undefined || account === '') return true;
  if (recorded === null) return true;
  return recorded === account;
}

/** Transaction ids and content hashes already recorded on prior extractions. */
export function seenStatementIds(books: Books, bankAccount?: string): Set<string> {
  const seen = new Set<string>();
  for (const extraction of books.extractions()) {
    const found = idsFromChecks(extraction.checks);
    if (!extractionMatchesAccount(found.bankAccount, bankAccount)) continue;
    for (const id of found.ids) seen.add(id);
  }
  return seen;
}

function contentOccurrenceKey(hash: string, occurrence: number): string {
  return `${hash}#${String(occurrence)}`;
}

function alreadySeen(seen: Set<string>, batch: Set<string>, key: string, legacyHash: string | null): boolean {
  if (seen.has(key) || batch.has(key)) return true;
  // Older extracts stored the bare content hash for the first occurrence.
  return legacyHash !== null && (seen.has(legacyHash) || batch.has(legacyHash));
}

/** Splits rows into those not seen before and those already ingested. */
export function dedupeStatementRows<T extends DedupableRow>(
  rows: readonly T[],
  seen: Set<string>,
): { readonly kept: T[]; readonly duplicates: T[]; readonly keys: string[] } {
  const kept: T[] = [];
  const duplicates: T[] = [];
  const keys: string[] = [];
  const batch = new Set<string>();
  const occurrence = new Map<string, number>();
  for (const row of rows) {
    if (rowHasExternalId(row)) {
      const key = externalKey(row);
      keys.push(key);
      if (seen.has(key) || batch.has(key) || seen.has(row.transactionId) || batch.has(row.transactionId)) {
        duplicates.push(row);
        continue;
      }
      kept.push(row);
      seen.add(key);
      batch.add(key);
      continue;
    }
    const n = occurrence.get(row.contentHash) ?? 0;
    occurrence.set(row.contentHash, n + 1);
    const key = contentOccurrenceKey(row.contentHash, n);
    keys.push(key);
    if (alreadySeen(seen, batch, key, n === 0 ? row.contentHash : null)) {
      duplicates.push(row);
      continue;
    }
    kept.push(row);
    seen.add(key);
    batch.add(key);
  }
  return { kept, duplicates, keys };
}
