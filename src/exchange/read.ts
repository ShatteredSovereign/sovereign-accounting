/**
 * Reader-side core validation shared by both import directions, plus compatibility warnings and
 * preservation of unknown additive fields.
 */
import { copyFields, isRecord, refuse, setField, viewAs, type SafeObject } from './json.ts';
import {
  readArray,
  trialBalanceFromBalances,
  unknownFields,
  validateAccounts,
  validateEntries,
  validatePriorYearLock,
  validateTrialBalance,
  type BalanceMap,
} from './validate.ts';
import type {
  ExchangeAccount,
  ExchangeCore,
  ExchangeJournalEntry,
  ExchangeTrialBalance,
  PriorYearLock,
} from './types.ts';

const MAX_ACCOUNTS = 200_000;
const MAX_ENTRIES = 500_000;
const KNOWN_ENVELOPE_KEYS: ReadonlySet<string> = new Set([
  'format', 'schemaMajor', 'schemaMinor', 'producerApp', 'producerVersion', 'kind', 'exportedAt',
  'fiscalYear', 'entityName', 'currency', 'integritySha256', 'core', 'extensions',
]);
const KNOWN_CORE_KEYS: ReadonlySet<string> = new Set(['accounts', 'journalEntries', 'trialBalance', 'priorYearLock']);

/** A validated core plus the balances implied by its journal entries. */
export interface ReadCore {
  readonly core: ExchangeCore;
  readonly accounts: readonly ExchangeAccount[];
  readonly entries: readonly ExchangeJournalEntry[];
  readonly balances: BalanceMap;
  readonly trialBalance: ExchangeTrialBalance;
  readonly priorYearLock: PriorYearLock | null;
  readonly numbers: ReadonlySet<string>;
}

function countUnknown(obj: Record<string, unknown>, known: ReadonlySet<string>): number {
  return Object.keys(obj).filter((k) => !known.has(k)).length;
}

/** Validates `core` of an opened envelope. `trialBalanceBase` adds balances the snapshot must also include. */
export function readCore(env: SafeObject, warnings: string[]): ReadCore {
  const coreObj = env['core'];
  if (!isRecord(coreObj)) refuse('core must be an object');
  const { accounts, numbers } = validateAccounts(readArray(coreObj, 'accounts', 'core', MAX_ACCOUNTS));
  const { entries, balances } = validateEntries(readArray(coreObj, 'journalEntries', 'core', MAX_ENTRIES), numbers);
  const trialBalance = validateTrialBalance(coreObj['trialBalance'], trialBalanceFromBalances(balances, null));
  const priorYearLock = validatePriorYearLock(coreObj['priorYearLock']);
  const unknownCore = countUnknown(coreObj, KNOWN_CORE_KEYS);
  if (unknownCore > 0) warnings.push(`preserved ${unknownCore} unknown additive field(s) in core`);
  return { core: viewAs(coreObj), accounts, entries, balances, trialBalance, priorYearLock, numbers };
}

/** Collects unknown top-level envelope fields and extensions so callers can round-trip them. */
export function collectPreserved(env: SafeObject, warnings: string[]): SafeObject {
  const preserved = unknownFields(env, KNOWN_ENVELOPE_KEYS);
  const count = Object.keys(preserved).length;
  if (count > 0) warnings.push(`preserved ${count} unknown additive top-level field(s)`);
  const extensions = env['extensions'];
  if (isRecord(extensions)) {
    setField(preserved, 'extensions', extensions);
  }
  const core = env['core'];
  if (isRecord(core)) {
    const unknownCore = unknownFields(core, KNOWN_CORE_KEYS);
    if (Object.keys(unknownCore).length > 0) setField(preserved, 'core', unknownCore);
  }
  return preserved;
}

/** Warns about accounts referenced by the file that the receiving books do not have. */
export function warnUnknownAccounts(accounts: readonly ExchangeAccount[], known: readonly string[] | undefined, warnings: string[]): void {
  if (known === undefined) return;
  const set = new Set(known);
  const missing = accounts.filter((a) => !set.has(a.number)).map((a) => a.number);
  if (missing.length > 0) warnings.push(`${missing.length} account(s) not in the receiving chart of accounts: ${missing.slice(0, 20).join(', ')}`);
}

/** Notes stripped prototype-pollution keys. */
export function warnStripped(stripped: number, warnings: string[]): void {
  if (stripped > 0) warnings.push(`stripped ${stripped} prototype-pollution key(s) (__proto__, constructor or prototype)`);
}

/** Copies a lock into a null-prototype object. */
export function cloneLock(lock: PriorYearLock): PriorYearLock {
  return viewAs(copyFields(lock));
}
