/**
 * Deterministic statement-row identity: issuer reference when present, otherwise
 * a SHA-256 of the normalized dates, description, and integer-cent amount.
 */
import { sha256, toHex } from '../core/hash.ts';

function normalizeDesc(description: string): string {
  return description.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Content hash used when the issuer did not print a transaction id. */
export function statementContentHash(
  txnDate: string,
  postDate: string,
  description: string,
  amountCents: bigint,
): string {
  return toHex(sha256(`${txnDate}|${postDate}|${normalizeDesc(description)}|${amountCents.toString()}`));
}

/** Deterministic transaction id: issuer reference when present, otherwise the content hash. */
export function statementTransactionId(
  issuerRef: string | null,
  txnDate: string,
  postDate: string,
  description: string,
  amountCents: bigint,
): string {
  if (issuerRef !== null && issuerRef.trim() !== '') return `ref:${issuerRef.trim()}`;
  return `txn:${statementContentHash(txnDate, postDate, description, amountCents)}`;
}
