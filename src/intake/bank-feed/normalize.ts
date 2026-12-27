/**
 * Normalize OFX/QFX/QBO and bank CSV statements into the shared bank-feed transaction model.
 */
import { parseBankCsv } from '../bank-csv/parse.ts';
import { parseOfxStatement } from '../ofx.ts';
import type { BankFeedSourceKind, BankFeedTransaction } from './types.ts';

function ofxKind(filename: string): BankFeedSourceKind {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.qfx')) return 'qfx';
  if (lower.endsWith('.qbo')) return 'qbo';
  return 'ofx';
}

/** True when the filename is a supported hash-dedupe bank statement. */
export function isBankStatementFilename(filename: string): boolean {
  return /\.(ofx|qfx|qbo|csv)$/i.test(filename);
}

/** Parses an OFX, QFX, or QBO statement into bank-feed transactions. */
export function bankFeedFromOfx(bytes: Uint8Array, filename: string, accountFallback: string): BankFeedTransaction[] {
  const stmt = parseOfxStatement(bytes);
  const accountKey = stmt.accountId ?? accountFallback;
  const sourceKind = ofxKind(filename);
  return stmt.transactions.map((tx) => ({
    accountKey,
    postedDate: tx.date,
    amountCents: tx.amountCents,
    payeeOrMemo: tx.name || tx.memo || 'OFX Transaction',
    externalId: tx.fitId,
    sourceKind,
  }));
}

/** Parses a bank CSV into bank-feed transactions. CSV rows have no FITID. */
export function bankFeedFromCsv(bytes: Uint8Array, accountKey: string): BankFeedTransaction[] {
  const stmt = parseBankCsv(bytes);
  return stmt.rows.map((row) => ({
    accountKey,
    postedDate: row.date,
    amountCents: row.amountCents,
    payeeOrMemo: row.description,
    externalId: '',
    sourceKind: 'csv' as const,
  }));
}

/** Dispatches a statement file to the matching parser. */
export function bankFeedFromStatementFile(
  bytes: Uint8Array,
  filename: string,
  accountKey: string,
): BankFeedTransaction[] {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.ofx') || lower.endsWith('.qfx') || lower.endsWith('.qbo')) {
    return bankFeedFromOfx(bytes, filename, accountKey);
  }
  if (lower.endsWith('.csv')) return bankFeedFromCsv(bytes, accountKey);
  throw new Error('bank import supports .ofx, .qfx, .qbo, and .csv files');
}
