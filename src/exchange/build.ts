/**
 * Writer-side normalization: turns caller input (bigint or string cents) into the canonical v1.0
 * core payload, deriving deterministic entry ids and the trial balance snapshot.
 */
import { canonicalExchangeJson, copyFields, safeObject, sha256Hex, viewAs, type SafeObject } from './json.ts';
import {
  addEntryBalances,
  centsString,
  parseCents,
  trialBalanceFromBalances,
  validateAccounts,
  validateEntries,
  validatePriorYearLock,
  type BalanceMap,
} from './validate.ts';
import type {
  ExchangeAccountInput,
  ExchangeJournalEntry,
  ExchangeJournalEntryInput,
  PriorYearLock,
} from './types.ts';

const SIDES: ReadonlyMap<string, 'D' | 'C'> = new Map([['A', 'D'], ['X', 'D'], ['L', 'C'], ['E', 'C'], ['R', 'C']]);

function inputCents(value: bigint | string, label: string): string {
  if (typeof value === 'bigint') return centsString(value);
  return centsString(parseCents(value, label));
}

function normalizeAccounts(accounts: readonly ExchangeAccountInput[]): SafeObject[] {
  return accounts.map((a) => {
    const out = safeObject();
    out['number'] = a.number;
    out['name'] = a.name;
    out['class'] = a.class;
    out['normal'] = a.normal ?? SIDES.get(a.class) ?? 'D';
    return out;
  });
}

function normalizeEntry(entry: ExchangeJournalEntryInput, defaultSource: string): SafeObject {
  const out = safeObject();
  out['date'] = entry.date;
  out['memo'] = entry.memo;
  out['kind'] = entry.kind ?? (defaultSource === 'cpa-aje' ? 'adjusting' : 'book');
  out['source'] = entry.source ?? defaultSource;
  out['lines'] = entry.lines.map((l) => {
    const line = safeObject();
    line['account'] = l.account;
    line['amountCents'] = inputCents(l.amountCents, `entry ${entry.date} line amountCents`);
    if (l.memo !== undefined) line['memo'] = l.memo;
    return line;
  });
  // Content-derived id (FM-024): the same entry always gets the same id, so re-imports are idempotent.
  out['id'] = entry.id ?? `${out['source']}-${sha256Hex(canonicalExchangeJson(out)).slice(0, 32)}`;
  return out;
}

/** Options for `buildCore`. */
export interface BuildCoreInput {
  readonly accounts: readonly ExchangeAccountInput[];
  readonly journalEntries: readonly ExchangeJournalEntryInput[];
  readonly defaultSource: string;
  readonly priorYearLock?: PriorYearLock;
}

/** Builds a validated canonical core payload. */
export function buildCore(input: BuildCoreInput): SafeObject {
  const accounts = normalizeAccounts(input.accounts);
  const { numbers } = validateAccounts(accounts);
  const entries = input.journalEntries.map((e) => normalizeEntry(e, input.defaultSource));
  const { entries: checked } = validateEntries(entries, numbers);
  const balances: BalanceMap = new Map();
  addEntryBalances(balances, checked);
  const core = safeObject();
  core['accounts'] = accounts;
  core['journalEntries'] = entries;
  core['trialBalance'] = viewAs(trialBalanceFromBalances(balances, snapshotDate(checked)));
  if (input.priorYearLock !== undefined) {
    validatePriorYearLock(input.priorYearLock);
    core['priorYearLock'] = copyFields(input.priorYearLock);
  }
  return core;
}

function snapshotDate(entries: readonly ExchangeJournalEntry[]): string | null {
  const dates = entries.map((e) => e.date).sort();
  return dates.length === 0 ? null : (dates[dates.length - 1] ?? null);
}
