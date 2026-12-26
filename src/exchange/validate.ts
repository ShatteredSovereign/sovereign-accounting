/**
 * Field-level validation for Sovereign Portable Exchange cores: accounts, balanced integer-cent
 * journal entries, trial balance tie-out and Prior-Year Hard Lock. Every check fails closed.
 */
import { isRecord, refuse, safeObject, setField, viewAs, type SafeObject } from './json.ts';
import type {
  ExchangeAccount,
  ExchangeJournalEntry,
  ExchangeJson,
  ExchangeLine,
  ExchangeTrialBalance,
  ExchangeTrialBalanceRow,
  PriorYearLock,
} from './types.ts';

const MAX_ABS_CENTS = 1_000_000_000_000_000n;
const MAX_ENTRIES = 500_000;
const MAX_LINES_PER_ENTRY = 10_000;
const CENTS_RE = /^(0|-?[1-9][0-9]{0,15})$/;
const DATE_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const CLASSES: ReadonlySet<string> = new Set(['A', 'L', 'E', 'R', 'X']);
const SIDES: ReadonlySet<string> = new Set(['D', 'C']);
const MAX_ACCOUNT_NUMBER_CHARS = 64;
const MAX_ACCOUNT_NAME_CHARS = 500;
const MAX_ID_CHARS = 200;
const MAX_MEMO_CHARS = 2000;
const MAX_SOURCE_CHARS = 100;
const KINDS: ReadonlySet<string> = new Set(['book', 'adjusting', 'reversing', 'opening']);

/** Reads a required string field with a length cap. */
export function readString(obj: SafeObject, key: string, label: string, max = 1000): string {
  const v = obj[key];
  if (typeof v !== 'string' || v.length === 0 || v.length > max) {
    refuse(`${label}.${key} must be a non-empty string of at most ${max} characters`);
  }
  return v;
}

/** Reads a required array field with an item cap. */
export function readArray(obj: SafeObject, key: string, label: string, max: number): unknown[] {
  const v = obj[key];
  if (!Array.isArray(v)) refuse(`${label}.${key} must be an array`);
  if (v.length > max) refuse(`${label}.${key} has more than ${max} items`);
  return v;
}

/** True for a real YYYY-MM-DD calendar date. */
export function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/** Parses a canonical integer-cent string into bigint, refusing floats, exponents and leading zeros. */
export function parseCents(value: unknown, label: string): bigint {
  if (typeof value !== 'string' || !CENTS_RE.test(value)) {
    refuse(`${label} must be a canonical integer-cent string (for example "1250" or "-300")`);
  }
  const cents = BigInt(value);
  if (cents > MAX_ABS_CENTS || cents < -MAX_ABS_CENTS) refuse(`${label} is outside the supported cents range`);
  return cents;
}

/** Formats bigint cents as the canonical decimal string. */
export function centsString(cents: bigint): string {
  return cents.toString(10);
}

function asObject(value: unknown, label: string): SafeObject {
  if (!isRecord(value)) refuse(`${label} must be an object`);
  return value as SafeObject;
}

function validateAccount(value: unknown, index: number): ExchangeAccount {
  const label = `core.accounts[${index}]`;
  const obj = asObject(value, label);
  const cls = readString(obj, 'class', label, 1);
  const normal = readString(obj, 'normal', label, 1);
  if (!CLASSES.has(cls)) refuse(`${label}.class must be one of A, L, E, R, X`);
  if (!SIDES.has(normal)) refuse(`${label}.normal must be D or C`);
  readString(obj, 'number', label, MAX_ACCOUNT_NUMBER_CHARS);
  readString(obj, 'name', label, MAX_ACCOUNT_NAME_CHARS);
  return viewAs(obj);
}

/** Validates the chart of accounts and returns the set of account numbers. */
export function validateAccounts(values: readonly unknown[]): { accounts: ExchangeAccount[]; numbers: Set<string> } {
  const numbers = new Set<string>();
  const accounts = values.map((v, i) => {
    const account = validateAccount(v, i);
    if (numbers.has(account.number)) refuse(`core.accounts has duplicate account number ${account.number}`);
    numbers.add(account.number);
    return account;
  });
  return { accounts, numbers };
}

function validateLine(value: unknown, label: string, numbers: ReadonlySet<string>): { line: ExchangeLine; cents: bigint } {
  const obj = asObject(value, label);
  const account = readString(obj, 'account', label, 64);
  if (!numbers.has(account)) refuse(`${label}.account ${account} is not in core.accounts`);
  if (obj['memo'] !== undefined && typeof obj['memo'] !== 'string') refuse(`${label}.memo must be a string`);
  return { line: viewAs(obj), cents: parseCents(obj['amountCents'], `${label}.amountCents`) };
}

function validateEntry(value: unknown, index: number, numbers: ReadonlySet<string>): { entry: ExchangeJournalEntry; sums: Map<string, bigint> } {
  const label = `core.journalEntries[${index}]`;
  const obj = asObject(value, label);
  readString(obj, 'id', label, MAX_ID_CHARS);
  readString(obj, 'memo', label, MAX_MEMO_CHARS);
  readString(obj, 'source', label, MAX_SOURCE_CHARS);
  if (!isIsoDate(obj['date'])) refuse(`${label}.date must be a real YYYY-MM-DD date`);
  const kind = obj['kind'];
  if (typeof kind !== 'string' || !KINDS.has(kind)) refuse(`${label}.kind must be book, adjusting, reversing or opening`);
  const lines = readArray(obj, 'lines', label, MAX_LINES_PER_ENTRY);
  if (lines.length < 2) refuse(`${label} must have at least two lines`);
  const sums = new Map<string, bigint>();
  let total = 0n;
  lines.forEach((l, j) => {
    const { line, cents } = validateLine(l, `${label}.lines[${j}]`, numbers);
    total += cents;
    sums.set(line.account, (sums.get(line.account) ?? 0n) + cents);
  });
  if (total !== 0n) refuse(`${label} (${typeof obj['id'] === 'string' ? obj['id'] : 'unknown id'}) is unbalanced: lines sum to ${total} cents, not 0`);
  return { entry: viewAs(obj), sums };
}

/** Per-account debit-positive balances accumulated from journal entries. */
export type BalanceMap = Map<string, bigint>;

/** Validates journal entries (unique ids, known accounts, each balanced to zero) and accumulates balances. */
export function validateEntries(values: readonly unknown[], numbers: ReadonlySet<string>): { entries: ExchangeJournalEntry[]; balances: BalanceMap } {
  if (values.length > MAX_ENTRIES) refuse(`core.journalEntries has more than ${MAX_ENTRIES} entries`);
  const ids = new Set<string>();
  const balances: BalanceMap = new Map();
  const entries = values.map((v, i) => {
    const { entry, sums } = validateEntry(v, i, numbers);
    if (ids.has(entry.id)) refuse(`core.journalEntries has duplicate entry id ${entry.id}`);
    ids.add(entry.id);
    for (const [acct, cents] of sums) balances.set(acct, (balances.get(acct) ?? 0n) + cents);
    return entry;
  });
  return { entries, balances };
}

/** Adds the balances of more entries (already validated) into a balance map. */
export function addEntryBalances(balances: BalanceMap, entries: readonly ExchangeJournalEntry[]): void {
  for (const entry of entries) {
    for (const line of entry.lines) {
      balances.set(line.account, (balances.get(line.account) ?? 0n) + parseCents(line.amountCents, 'amountCents'));
    }
  }
}

/** Builds a trial balance snapshot from balances, sorted by account number, omitting all-zero accounts. */
export function trialBalanceFromBalances(balances: BalanceMap, asOf: string | null): ExchangeTrialBalance {
  const rows: ExchangeTrialBalanceRow[] = [];
  let totalDebit = 0n;
  let totalCredit = 0n;
  for (const account of [...balances.keys()].sort()) {
    const balance = balances.get(account) ?? 0n;
    if (balance === 0n) continue;
    const debit = balance > 0n ? balance : 0n;
    const credit = balance < 0n ? -balance : 0n;
    totalDebit += debit;
    totalCredit += credit;
    rows.push({ account, debitCents: centsString(debit), creditCents: centsString(credit), balanceCents: centsString(balance) });
  }
  return { asOf, rows, totalDebitCents: centsString(totalDebit), totalCreditCents: centsString(totalCredit) };
}

function rowSignature(row: SafeObject, label: string): string {
  const account = readString(row, 'account', label, MAX_ACCOUNT_NUMBER_CHARS);
  const debit = parseCents(row['debitCents'], `${label}.debitCents`);
  const credit = parseCents(row['creditCents'], `${label}.creditCents`);
  const balance = parseCents(row['balanceCents'], `${label}.balanceCents`);
  if (debit < 0n || credit < 0n) refuse(`${label} debit and credit must not be negative`);
  if (debit - credit !== balance) refuse(`${label}.balanceCents must equal debitCents minus creditCents`);
  // Compare net balances so a writer that shows gross debit and credit columns still ties.
  return `${account}|${balance}`;
}

function readTotals(tb: SafeObject): { debit: bigint; credit: bigint } {
  return {
    debit: parseCents(tb['totalDebitCents'], 'core.trialBalance.totalDebitCents'),
    credit: parseCents(tb['totalCreditCents'], 'core.trialBalance.totalCreditCents'),
  };
}

function assertTies(tb: SafeObject, seen: readonly string[], want: readonly string[], expected: ExchangeTrialBalance): void {
  const totals = readTotals(tb);
  const sameRows = seen.length === want.length && seen.every((s, i) => s === want[i]);
  const sameTotals = totals.debit === BigInt(expected.totalDebitCents) && totals.credit === BigInt(expected.totalCreditCents);
  if (!sameRows || !sameTotals) refuse('core.trialBalance does not tie to the journal entries in this file');
  if (totals.debit !== totals.credit) refuse('core.trialBalance is out of balance');
}

/** Validates the trial balance snapshot and checks that it ties exactly to the journal balances. */
export function validateTrialBalance(value: unknown, expected: ExchangeTrialBalance): ExchangeTrialBalance {
  const tb = asObject(value, 'core.trialBalance');
  if (tb['asOf'] !== null && !isIsoDate(tb['asOf'])) refuse('core.trialBalance.asOf must be null or a YYYY-MM-DD date');
  const rows = readArray(tb, 'rows', 'core.trialBalance', MAX_ENTRIES);
  const allSeen = rows.map((r, i) => rowSignature(asObject(r, `core.trialBalance.rows[${i}]`), `core.trialBalance.rows[${i}]`)).sort();
  const seen = allSeen.filter((x) => !x.endsWith('|0'));
  if (new Set(allSeen.map((x) => x.split('|')[0])).size !== allSeen.length) refuse('core.trialBalance lists an account more than once');
  const want = expected.rows.map((r) => `${r.account}|${BigInt(r.balanceCents)}`).sort();
  assertTies(tb, seen, want, expected);
  return viewAs(tb);
}

/** Validates an optional Prior-Year Hard Lock. */
export function validatePriorYearLock(value: unknown): PriorYearLock | null {
  if (value === undefined || value === null) return null;
  const lock = asObject(value, 'core.priorYearLock');
  if (!isIsoDate(lock['lockedThroughDate'])) refuse('core.priorYearLock.lockedThroughDate must be a real YYYY-MM-DD date');
  readString(lock, 'lockedBy', 'core.priorYearLock', MAX_ID_CHARS);
  readString(lock, 'reason', 'core.priorYearLock', MAX_MEMO_CHARS);
  return viewAs(lock);
}

/** Collects the keys of an object that are not in `known`, preserving their values. */
export function unknownFields(obj: SafeObject, known: ReadonlySet<string>): SafeObject {
  const out = safeObject();
  for (const key of Object.keys(obj)) {
    if (!known.has(key)) setField(out, key, obj[key] as ExchangeJson);
  }
  return out;
}
