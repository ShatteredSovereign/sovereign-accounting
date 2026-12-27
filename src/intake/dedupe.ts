/**
 * Deterministic SHA-256 bank-feed dedupe across SimpleFIN, OFX, QFX, QBO, and CSV.
 * Primary hash includes the external id / FITID. Fallback hash matches overlapping
 * statements that describe the same posted row under a different identifier.
 */
import { sha256, toHex } from '../core/hash.ts';
import type { BankFeedSourceKind, BankFeedTransaction } from './bank-feed/types.ts';

/** Canonical fields hashed by computeTransactionDedupeHash. */
export interface TransactionDedupeFields {
  readonly accountKey: string;
  readonly postedDate: string;
  readonly amountCents: bigint;
  readonly normalizedPayeeOrMemo: string;
  readonly externalIdOrFitId: string;
}

/** One previously imported row recorded in the append-only bank-feed ledger. */
export interface BankFeedLedgerRecord {
  readonly primaryHash: string;
  readonly fallbackHash: string;
  readonly sourceKind: BankFeedSourceKind;
  readonly externalId: string;
  readonly batchId: string;
  readonly accountKey: string;
  readonly postedDate: string;
  readonly amountCents: string;
  readonly payeeOrMemo: string;
}

/** Normalizes payee/memo text so the same merchant hashes identically across sources. */
export function normalizePayeeOrMemo(value: string): string {
  return value.normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ');
}

function canonicalPrimary(fields: TransactionDedupeFields): string {
  return [
    fields.accountKey.trim(),
    fields.postedDate,
    fields.amountCents.toString(),
    fields.normalizedPayeeOrMemo,
    fields.externalIdOrFitId.trim(),
  ].join('\u001f');
}

function canonicalFallback(fields: TransactionDedupeFields): string {
  return [
    fields.accountKey.trim(),
    fields.postedDate,
    fields.amountCents.toString(),
    fields.normalizedPayeeOrMemo,
  ].join('\u001f');
}

/** SHA-256 fingerprint of a normalized bank-feed transaction. */
export function computeTransactionDedupeHash(fields: TransactionDedupeFields): string {
  return toHex(sha256(canonicalPrimary(fields)));
}

/** SHA-256 fingerprint used when two sources describe the same row with different ids. */
export function computeTransactionFallbackHash(fields: TransactionDedupeFields): string {
  return toHex(sha256(canonicalFallback(fields)));
}

/** Builds the hash fields for a normalized bank-feed transaction. */
export function dedupeFieldsOf(tx: BankFeedTransaction): TransactionDedupeFields {
  return {
    accountKey: tx.accountKey,
    postedDate: tx.postedDate,
    amountCents: tx.amountCents,
    normalizedPayeeOrMemo: normalizePayeeOrMemo(tx.payeeOrMemo),
    externalIdOrFitId: tx.externalId,
  };
}

function consumeIndex(unused: Map<string, number[]>, hash: string): number | null {
  const slots = unused.get(hash);
  if (slots === undefined || slots.length === 0) return null;
  const idx = slots.shift();
  return idx === undefined ? null : idx;
}

function fallbackAllowed(incoming: BankFeedTransaction, existing: BankFeedLedgerRecord): boolean {
  if (incoming.externalId.trim() === '' || existing.externalId.trim() === '') return true;
  return incoming.sourceKind !== existing.sourceKind;
}

function indexExisting(existing: readonly BankFeedLedgerRecord[]): {
  readonly unusedPrimary: Map<string, number[]>;
  readonly unusedFallback: Map<string, number[]>;
} {
  const unusedPrimary = new Map<string, number[]>();
  const unusedFallback = new Map<string, number[]>();
  existing.forEach((rec, i) => {
    unusedPrimary.set(rec.primaryHash, [...(unusedPrimary.get(rec.primaryHash) ?? []), i]);
    unusedFallback.set(rec.fallbackHash, [...(unusedFallback.get(rec.fallbackHash) ?? []), i]);
  });
  return { unusedPrimary, unusedFallback };
}

function consumeFallbackMatch(
  tx: BankFeedTransaction,
  existing: readonly BankFeedLedgerRecord[],
  unusedFallback: Map<string, number[]>,
  fallbackHash: string,
): boolean {
  const fallbackSlots = unusedFallback.get(fallbackHash) ?? [];
  const matchAt = fallbackSlots.findIndex((idx) => {
    const rec = existing[idx];
    return rec !== undefined && fallbackAllowed(tx, rec);
  });
  if (matchAt < 0) return false;
  fallbackSlots.splice(matchAt, 1);
  return true;
}

function ledgerRecordOf(tx: BankFeedTransaction, primaryHash: string, fallbackHash: string): BankFeedLedgerRecord {
  return {
    primaryHash,
    fallbackHash,
    sourceKind: tx.sourceKind,
    externalId: tx.externalId,
    batchId: '',
    accountKey: tx.accountKey,
    postedDate: tx.postedDate,
    amountCents: tx.amountCents.toString(),
    payeeOrMemo: tx.payeeOrMemo,
  };
}

/**
 * Selects previously unseen rows. Duplicate primary hashes are skipped.
 * Fallback hashes skip a row when a different source already imported the same posted facts.
 */
export function selectNewBankFeedTransactions(
  incoming: readonly BankFeedTransaction[],
  existing: readonly BankFeedLedgerRecord[],
): { readonly accepted: BankFeedTransaction[]; readonly skippedDuplicateCount: number; readonly records: BankFeedLedgerRecord[] } {
  const { unusedPrimary, unusedFallback } = indexExisting(existing);
  const accepted: BankFeedTransaction[] = [];
  const records: BankFeedLedgerRecord[] = [];
  let skippedDuplicateCount = 0;
  for (const tx of incoming) {
    const fields = dedupeFieldsOf(tx);
    const primaryHash = computeTransactionDedupeHash(fields);
    const fallbackHash = computeTransactionFallbackHash(fields);
    if (consumeIndex(unusedPrimary, primaryHash) !== null) {
      consumeIndex(unusedFallback, fallbackHash);
      skippedDuplicateCount += 1;
      continue;
    }
    if (consumeFallbackMatch(tx, existing, unusedFallback, fallbackHash)) {
      skippedDuplicateCount += 1;
      continue;
    }
    accepted.push(tx);
    records.push(ledgerRecordOf(tx, primaryHash, fallbackHash));
  }
  return { accepted, skippedDuplicateCount, records };
}
