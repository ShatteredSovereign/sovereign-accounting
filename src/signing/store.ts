/**
 * Atomic file persistence for the Preparer Sign-Off Ledger (manifest JSON & JSONL export).
 * Enforces symlink rejection (FM-031), prototype-pollution guards (FM-014), and atomic rename (FM-006).
 */
import { fail } from '../core/errors.ts';
import { assertSafeJsonObject, readSafeTextOrNull, writeJsonAtomic } from './helpers.ts';
import { createEmptySignOffLedger } from './ledger.ts';
import { SIGNING_LEDGER_SCHEMA, type SignOffLedger } from './types.ts';

const MAX_SIGNING_LEDGER_BYTES = 33_554_432;

/** Load a sign-off ledger manifest from disk (returns an empty ledger if file does not exist). */
export function loadSignOffLedger(filePath: string): SignOffLedger {
  const raw = readSafeTextOrNull(filePath, MAX_SIGNING_LEDGER_BYTES);
  if (raw === null) return createEmptySignOffLedger();
  const parsed: unknown = JSON.parse(raw);
  assertSafeJsonObject(parsed);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    fail('INVALID_INPUT', 'Sign-off ledger must be a JSON object.');
  }
  const candidate = parsed as Partial<SignOffLedger>;
  if (candidate.schema !== SIGNING_LEDGER_SCHEMA || !Array.isArray(candidate.keys) || !Array.isArray(candidate.records)) {
    fail('INVALID_INPUT', 'Invalid sign-off ledger manifest structure.');
  }
  return candidate as SignOffLedger;
}

/** Atomically save a sign-off ledger manifest to disk. */
export function saveSignOffLedger(filePath: string, ledger: SignOffLedger): void {
  const schema: string = ledger.schema;
  if (schema !== SIGNING_LEDGER_SCHEMA) {
    fail('INVALID_INPUT', 'Cannot save ledger with invalid schema.');
  }
  writeJsonAtomic(filePath, ledger);
}

/** Serialize sign-off records as append-only JSONL for external backup or archival tooling. */
export function serializeSignOffRecordsJsonl(ledger: SignOffLedger): string {
  return ledger.records.map((r) => JSON.stringify(r)).join('\n') + (ledger.records.length > 0 ? '\n' : '');
}
