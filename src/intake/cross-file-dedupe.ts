/**
 * Cross-file statement dedupe. Overlapping monthly or multi-year statements
 * share transaction_id values (or a content hash when the issuer printed none),
 * so the second file does not propose the same row twice.
 */
import type { Books } from '../core/books.ts';
import type { Json } from '../core/canonical.ts';

/** Minimal identity carried by an ingested statement row. */
export interface DedupableRow {
  readonly transactionId: string;
  readonly contentHash: string;
}

function idsFromChecks(checks: Json): string[] {
  if (checks === null || typeof checks !== 'object' || Array.isArray(checks)) return [];
  const rec = checks as { readonly transactionIds?: unknown; readonly contentHashes?: unknown };
  const out: string[] = [];
  if (Array.isArray(rec.transactionIds)) {
    for (const id of rec.transactionIds) if (typeof id === 'string' && id !== '') out.push(id);
  }
  if (Array.isArray(rec.contentHashes)) {
    for (const id of rec.contentHashes) if (typeof id === 'string' && id !== '') out.push(id);
  }
  return out;
}

/** Transaction ids and content hashes already recorded on prior extractions. */
export function seenStatementIds(books: Books): Set<string> {
  const seen = new Set<string>();
  for (const extraction of books.extractions()) {
    for (const id of idsFromChecks(extraction.checks)) seen.add(id);
  }
  return seen;
}

/** Splits rows into those not seen before and those already ingested. */
export function dedupeStatementRows<T extends DedupableRow>(
  rows: readonly T[],
  seen: Set<string>,
): { readonly kept: T[]; readonly duplicates: T[] } {
  const kept: T[] = [];
  const duplicates: T[] = [];
  const batch = new Set<string>();
  for (const row of rows) {
    const keys = [row.transactionId, row.contentHash];
    if (keys.some((k) => seen.has(k) || batch.has(k))) {
      duplicates.push(row);
      continue;
    }
    kept.push(row);
    for (const k of keys) {
      seen.add(k);
      batch.add(k);
    }
  }
  return { kept, duplicates };
}
