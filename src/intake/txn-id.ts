/**
 * Deterministic statement-row identity: issuer reference when present, otherwise
 * a SHA-256 of the normalized dates, description, and integer-cent amount.
 * Normalization is shared by CSV and PDF intake so overlapping files hash alike.
 */
import { fail } from '../core/errors.ts';
import { sha256, toHex } from '../core/hash.ts';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function collapseSpaces(value: string): string {
  let out = '';
  let pendingSpace = false;
  for (const ch of value) {
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      pendingSpace = out !== '';
      continue;
    }
    if (pendingSpace) out += ' ';
    pendingSpace = false;
    out += ch;
  }
  return out;
}

/** Lower-cases, NFC-normalizes, and collapses whitespace in a statement description. */
export function normalizeStatementDescription(description: string): string {
  return collapseSpaces(description.normalize('NFC').toLowerCase()).trim();
}

function assertIsoDate(label: string, value: string): void {
  if (!ISO_DATE.test(value)) {
    fail('INVALID_INPUT', `${label} must be YYYY-MM-DD`);
  }
}

/** Fields that identify one statement row across overlapping files. */
export interface StatementIdentity {
  readonly issuerRef: string | null;
  readonly txnDate: string;
  readonly postDate: string;
  readonly description: string;
  readonly amountCents: bigint;
}

/** Content hash used when the issuer did not print a transaction id. */
export function statementContentHash(
  txnDate: string,
  postDate: string,
  description: string,
  amountCents: bigint,
): string {
  assertIsoDate('txnDate', txnDate);
  assertIsoDate('postDate', postDate);
  const payload = `${txnDate}|${postDate}|${normalizeStatementDescription(description)}|${amountCents.toString()}`;
  return toHex(sha256(payload));
}

/** Deterministic transaction id: issuer reference when present, otherwise the content hash. */
export function statementTransactionId(id: StatementIdentity): string {
  if (id.issuerRef !== null && id.issuerRef.trim() !== '') return `ref:${id.issuerRef.trim()}`;
  return `txn:${statementContentHash(id.txnDate, id.postDate, id.description, id.amountCents)}`;
}
