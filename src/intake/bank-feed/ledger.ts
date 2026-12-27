/**
 * Append-only local ledger of imported bank-feed hashes and batch provenance.
 * Re-imports consult this file so overlapping statements stay idempotent.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readRegularFileSync, writeAtomicFile } from '../../backup/fs-safe.ts';
import { fail } from '../../core/errors.ts';
import { assertSafeJsonObject } from '../../signing/helpers.ts';
import type { BankFeedLedgerRecord } from '../dedupe.ts';
import { bankFeedStoreDir } from '../simplefin/store.ts';

const LEDGER_FILE = 'intake-ledger.json';
const SCHEMA = 'sovereign.bank-feed-ledger.v1';
const MAX_LEDGER_BYTES = 16 * 1024 * 1024;

/** On-disk bank-feed hash ledger. */
export interface BankFeedLedgerFile {
  readonly schemaVersion: typeof SCHEMA;
  readonly records: readonly BankFeedLedgerRecord[];
}

function ledgerPath(booksPath: string): string {
  return join(bankFeedStoreDir(booksPath), LEDGER_FILE);
}

function emptyLedger(): BankFeedLedgerFile {
  return { schemaVersion: SCHEMA, records: [] };
}

/** Loads the append-only bank-feed hash ledger, or an empty ledger when none exists. */
export function loadBankFeedLedger(booksPath: string): BankFeedLedgerFile {
  const path = ledgerPath(booksPath);
  if (!existsSync(path)) return emptyLedger();
  const raw = readRegularFileSync(path);
  if (raw.byteLength > MAX_LEDGER_BYTES) fail('INVALID_INPUT', 'bank-feed ledger exceeds the size cap');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString('utf8')) as unknown;
  } catch {
    fail('INVALID_INPUT', 'bank-feed ledger is corrupt');
  }
  assertSafeJsonObject(parsed);
  if (typeof parsed !== 'object' || parsed === null) fail('INVALID_INPUT', 'bank-feed ledger is corrupt');
  const rec = parsed as Record<string, unknown>;
  if (rec['schemaVersion'] !== SCHEMA || !Array.isArray(rec['records'])) {
    fail('INVALID_INPUT', 'bank-feed ledger is corrupt');
  }
  return { schemaVersion: SCHEMA, records: rec['records'] as BankFeedLedgerRecord[] };
}

/** Appends newly imported hash records. Existing rows are never rewritten. */
export function appendBankFeedLedger(booksPath: string, records: readonly BankFeedLedgerRecord[]): void {
  if (records.length === 0) return;
  const current = loadBankFeedLedger(booksPath);
  const next: BankFeedLedgerFile = {
    schemaVersion: SCHEMA,
    records: [...current.records, ...records],
  };
  writeAtomicFile(ledgerPath(booksPath), `${JSON.stringify(next)}\n`);
}
