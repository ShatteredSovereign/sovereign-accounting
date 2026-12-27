/**
 * Idempotent bank-feed import: hash-dedupe, propose new rows, persist batch provenance.
 * Nothing is posted; a person still signs and posts.
 */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Books, EntryDraft } from '../../core/books.ts';
import { fail, SaError } from '../../core/errors.ts';
import { hashFile, toHex } from '../../core/hash.ts';
import { selectNewBankFeedTransactions, type BankFeedLedgerRecord } from '../dedupe.ts';
import { appendBankFeedLedger, loadBankFeedLedger } from './ledger.ts';
import type { BankFeedImportResult, BankFeedTransaction } from './types.ts';

const DEFAULT_OFFSET_ACCOUNT = '6999';

/** Options for importing normalized bank-feed rows into open books. */
export interface BankFeedImportOptions {
  readonly books: Books;
  readonly booksPath: string;
  readonly actor: string;
  readonly bankAccount: string;
  readonly offsetAccount?: string;
  readonly sourceNo: string;
  readonly batchId?: string;
}

function newBatchId(): string {
  return `bf-${randomBytes(8).toString('hex')}`;
}

/** Writes a JSON snapshot of a SimpleFIN sync so proposals can cite a source document. */
export function writeSimpleFinSnapshot(payload: unknown): string {
  const snapDir = mkdtempSync(join(tmpdir(), 'sa-simplefin-'));
  const snapPath = join(snapDir, 'simplefin-accounts.json');
  writeFileSync(snapPath, `${JSON.stringify(payload, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v))}\n`);
  return snapPath;
}

/** Adds a source document, or reuses the existing one when the same bytes were already stored. */
export function ensureBankFeedSource(books: Books, path: string, actor: string): string {
  try {
    return books.addSource({ path, provenance: 'client' }, actor).displayNo;
  } catch (err) {
    if (!(err instanceof SaError) || err.code !== 'DUPLICATE') throw err;
    const sha = toHex(hashFile(path).sha256);
    const existing = books.sources().find((s) => s.sha256 === sha);
    if (existing === undefined) throw err;
    return existing.displayNo;
  }
}

function ensureAccount(
  books: Books,
  spec: { readonly number: string; readonly name: string; readonly cls: 'A' | 'X' },
  by: string,
): void {
  if (!books.accounts().some((a) => a.number === spec.number)) {
    books.addAccount({ number: spec.number, name: spec.name, class: spec.cls }, by);
  }
}

function proposeOne(
  books: Books,
  tx: BankFeedTransaction,
  opts: { readonly bankAccount: string; readonly offsetAccount: string; readonly actor: string; readonly sourceNo: string },
): number {
  const draft: EntryDraft = {
    date: tx.postedDate,
    memo: tx.payeeOrMemo || 'Imported bank transaction',
    lines: [
      { account: opts.bankAccount, amountCents: tx.amountCents },
      { account: opts.offsetAccount, amountCents: -tx.amountCents },
    ],
    cites: [{ source: opts.sourceNo }],
  };
  return books.propose(draft, opts.actor).id;
}

function stampBatch(records: readonly BankFeedLedgerRecord[], batchId: string): BankFeedLedgerRecord[] {
  return records.map((rec) => ({ ...rec, batchId }));
}

/**
 * Imports normalized bank-feed rows with SHA-256 hash-dedupe.
 * Duplicates are skipped and reported; they are never proposed twice.
 */
export function importBankFeedTransactions(
  transactions: readonly BankFeedTransaction[],
  opts: BankFeedImportOptions,
): BankFeedImportResult {
  const batchId = opts.batchId ?? newBatchId();
  const offsetAccount = opts.offsetAccount ?? DEFAULT_OFFSET_ACCOUNT;
  const ledger = loadBankFeedLedger(opts.booksPath);
  const selected = selectNewBankFeedTransactions(transactions, ledger.records);
  if (selected.accepted.length === 0) {
    return {
      importedCount: 0,
      skippedDuplicateCount: selected.skippedDuplicateCount,
      batchId,
      proposalIds: [],
    };
  }
  ensureAccount(opts.books, { number: opts.bankAccount, name: 'Checking / Bank', cls: 'A' }, opts.actor);
  ensureAccount(opts.books, { number: offsetAccount, name: 'Uncategorized Activity', cls: 'X' }, opts.actor);
  const proposalIds: number[] = [];
  for (const tx of selected.accepted) {
    if (tx.amountCents === 0n) continue;
    proposalIds.push(proposeOne(opts.books, tx, {
      bankAccount: opts.bankAccount,
      offsetAccount,
      actor: opts.actor,
      sourceNo: opts.sourceNo,
    }));
  }
  appendBankFeedLedger(opts.booksPath, stampBatch(selected.records, batchId));
  return {
    importedCount: proposalIds.length,
    skippedDuplicateCount: selected.skippedDuplicateCount,
    batchId,
    proposalIds,
  };
}

/** Converts a YYYY-MM-DD date to a UTC start-of-day Unix epoch. */
export function isoDateToStartEpoch(date: string): number {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(date)) fail('INVALID_INPUT', 'date must look like 2026-01-31');
  return Math.floor(Date.parse(`${date}T00:00:00Z`) / 1000);
}

/** Converts a YYYY-MM-DD date to a UTC end-of-day Unix epoch. */
export function isoDateToEndEpoch(date: string): number {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(date)) fail('INVALID_INPUT', 'date must look like 2026-01-31');
  return Math.floor(Date.parse(`${date}T23:59:59Z`) / 1000);
}

/** Default SimpleFIN sync window: the last 30 UTC days through today. */
export function defaultSimpleFinSyncWindow(nowMs = Date.now()): { readonly startEpoch: number; readonly endEpoch: number } {
  const endEpoch = Math.floor(nowMs / 1000);
  const startEpoch = endEpoch - 30 * 24 * 60 * 60;
  return { startEpoch, endEpoch };
}
