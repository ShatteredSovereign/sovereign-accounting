/**
 * Column profiles for bank and card CSV exports, and the one function that picks a profile.
 *
 * A profile says which column holds the date, description, amount (or money out and money in) and
 * running balance, and which way the amount's sign points. Every profile is normalised to one
 * convention: a positive amount is money INTO the account (a deposit, a card payment) and a
 * negative amount is money OUT (a withdrawal, a card purchase). That single convention is what lets
 * one rule turn a row into an entry for both a bank account (an asset) and a card (a liability).
 *
 * The named profiles describe the export layouts these banks have published and users have shared;
 * they are built and tested against synthetic look-alike files, not real statements, and a bank can
 * change its export at any time. When no named profile matches, a generic profile is built from
 * common header names and its guesses are listed so a person can check them.
 */
import { fail } from '../../core/errors.ts';
import { normalizeCsvHeader, type CsvRecord } from '../../core/csv.ts';
import { feedAmountColumn, looksLikeBrokerageHeaders, looksLikeCryptoHeaders } from '../feed-layout.ts';
import { looksLikeOnchainHeaders } from '../onchain-ledger.ts';
import { looksLikeRealizationHeaders } from '../realization-feed.ts';
import type { DateOrder } from './dates.ts';

/** How a profile finds the signed amount of a row: one signed column, separate out and in columns, an unsigned column plus a type column, or on-chain USDC principal plus fees. */
export type AmountRule =
  /** One signed column; positive means money in. */
  | { readonly kind: 'signed'; readonly column: string }
  /** Separate money-out and money-in columns, each written as a positive number. */
  | { readonly kind: 'split'; readonly out: string; readonly in: string }
  /** One unsigned column and a type column whose words say which way the money went. */
  | { readonly kind: 'typed'; readonly column: string; readonly type: string; readonly outWords: readonly string[]; readonly inWords: readonly string[] }
  /** On-chain ledger: signed USDC from principal, LP fee, gas fee, and action. */
  | {
    readonly kind: 'onchain';
    readonly action: string;
    readonly principal: string;
    readonly lpFee: string;
    readonly gasFee: string;
  };

/** A bank or card CSV layout: which columns hold the date, description, amount and balance, and the fixed date order if the bank always uses one. */
export interface Profile {
  readonly id: string;
  readonly label: string;
  /** Header names (lower case) that identify this layout. Empty for a file with no header row. */
  readonly header: readonly string[];
  /** For a file with no header row: names for its columns, in order, and a test of one record. */
  readonly headerless?: { readonly names: readonly string[]; readonly test: (fields: readonly string[]) => boolean };
  readonly date: string;
  /** Transaction date column when the export has one distinct from the posting date. */
  readonly txnDate?: string | null;
  /** Posting date column when the export has one. */
  readonly postDate?: string | null;
  /** Issuer reference / transaction id column when the export has one. */
  readonly reference?: string | null;
  /** Type / action column used to read card-feed sign convention. */
  readonly type?: string | null;
  /** Brokerage or crypto memo enrichment; omitted for ordinary bank CSVs. */
  readonly feed?: 'brokerage' | 'crypto' | null;
  /** True for 1099-B / 1099-DA tax-lot schedules that must not post cash. */
  readonly realization?: boolean;
  /** Fixed date order, or null to infer it from the file. */
  readonly order: DateOrder | null;
  readonly description: string;
  readonly amount: AmountRule;
  readonly balance: string | null;
}

/** The named bank and card profiles this reader knows, built and tested against synthetic look-alike files. */
export const PROFILES: readonly Profile[] = [
  {
    id: 'chase-checking', label: 'Chase checking or savings', header: ['details', 'posting date', 'description', 'amount', 'type', 'balance'],
    date: 'posting date', order: 'mdy', description: 'description', amount: { kind: 'signed', column: 'amount' }, balance: 'balance',
  },
  {
    id: 'chase-card', label: 'Chase credit card', header: ['transaction date', 'post date', 'description', 'category', 'type', 'amount'],
    date: 'post date', txnDate: 'transaction date', postDate: 'post date', order: 'mdy', description: 'description', amount: { kind: 'signed', column: 'amount' }, balance: null,
  },
  {
    id: 'bofa-checking', label: 'Bank of America checking or savings', header: ['date', 'description', 'amount', 'running bal.'],
    date: 'date', order: 'mdy', description: 'description', amount: { kind: 'signed', column: 'amount' }, balance: 'running bal.',
  },
  {
    id: 'bofa-card', label: 'Bank of America credit card', header: ['posted date', 'reference number', 'payee', 'address', 'amount'],
    date: 'posted date', postDate: 'posted date', reference: 'reference number', order: 'mdy', description: 'payee', amount: { kind: 'signed', column: 'amount' }, balance: null,
  },
  {
    id: 'wells-fargo', label: 'Wells Fargo (no header row)', header: [],
    headerless: {
      names: ['date', 'amount', 'marker', 'check number', 'description'],
      test: (f) => f.length === 5 && /^[0-9]{1,2}\/[0-9]{1,2}\/[0-9]{4}$/.test((f[0] ?? '').trim()) && (f[2] ?? '').trim() === '*' && /[0-9]/.test(f[1] ?? ''),
    },
    date: 'date', order: 'mdy', description: 'description', amount: { kind: 'signed', column: 'amount' }, balance: null,
  },
  {
    id: 'capital-one-card', label: 'Capital One credit card', header: ['transaction date', 'posted date', 'card no.', 'description', 'category', 'debit', 'credit'],
    date: 'posted date', txnDate: 'transaction date', postDate: 'posted date', order: null, description: 'description', amount: { kind: 'split', out: 'debit', in: 'credit' }, balance: null,
  },
  {
    id: 'capital-one-360', label: 'Capital One 360 checking or savings',
    header: ['account number', 'transaction description', 'transaction date', 'transaction type', 'transaction amount', 'balance'],
    date: 'transaction date', order: 'mdy', description: 'transaction description',
    amount: { kind: 'typed', column: 'transaction amount', type: 'transaction type', outWords: ['debit'], inWords: ['credit'] }, balance: 'balance',
  },
];

/** Ids accepted by the profile option: every named profile plus generic. */
export const PROFILE_IDS: readonly string[] = [...PROFILES.map((p) => p.id), 'generic'];

/** Resolved bank CSV profile, header row index, column map, and reader assumptions. */
export interface Mapping {
  readonly profile: Profile;
  /** Index into the records of the header row, or -1 when the file has none. */
  readonly headerIndex: number;
  readonly columns: ReadonlyMap<string, number>;
  /** What a generic mapping had to guess; empty for a named profile. */
  readonly assumptions: readonly string[];
}

const SEARCH_ROWS = 30;

function tryNamedProfile(records: readonly CsvRecord[], forced: string | undefined, limit: number): Mapping | null {
  if (forced === 'generic') return null;
  const candidates = forced === undefined ? PROFILES : PROFILES.filter((p) => p.id === forced);
  const named = findNamedMapping(records, candidates, limit);
  if (named !== null) return named;
  if (forced !== undefined) {
    fail('INVALID_INPUT', 'the file does not have the ' + forced + ' layout in its first ' + String(SEARCH_ROWS) + ' rows');
  }
  return null;
}

/** Pick the profile for a file: the named one asked for, else the first record that matches a
 *  named profile (the most specific wins), else a generic guess from header names. */
function findNamedMapping(records: readonly CsvRecord[], candidates: readonly Profile[], limit: number): Mapping | null {
  for (let i = 0; i < limit; i++) {
    const found = matchNamed(candidates, records[i]?.fields ?? [], i);
    if (found) return found;
  }
  return null;
}

function findGenericMapping(records: readonly CsvRecord[], limit: number): Mapping | null {
  for (let i = 0; i < limit; i++) {
    const g = genericMapping(records[i]?.fields ?? [], i);
    if (g) return g;
  }
  return null;
}

/** Pick the profile for a file: the named one asked for, else the first record that matches a
 *  named profile (the most specific wins), else a generic guess from header names. */
export function detectProfile(records: readonly CsvRecord[], forced?: string): Mapping {
  if (forced !== undefined && !PROFILE_IDS.includes(forced)) {
    fail('INVALID_INPUT', 'unknown profile ' + JSON.stringify(forced) + '; known: ' + PROFILE_IDS.join(', '));
  }
  const limit = Math.min(records.length, SEARCH_ROWS);
  const named = tryNamedProfile(records, forced, limit);
  if (named !== null) return named;
  const generic = findGenericMapping(records, limit);
  if (generic !== null) return generic;
  return fail('INVALID_INPUT', 'no header row with a date column and an amount (or debit and credit) column was found; this does not look like a bank or card CSV');
}

function matchesHeaderProfile(p: Profile, names: readonly string[], best: Mapping | null): boolean {
  if (!p.header.every((h) => names.includes(h))) return false;
  return best === null || p.header.length > best.profile.header.length;
}

function matchHeaderless(p: Profile, fields: readonly string[], index: number): Mapping | null {
  if (p.headerless === undefined || index !== 0 || !p.headerless.test(fields)) return null;
  return { profile: p, headerIndex: -1, columns: indexOf(p.headerless.names), assumptions: [] };
}

function matchNamed(candidates: readonly Profile[], fields: readonly string[], index: number): Mapping | null {
  const names = fields.map(normalizeCsvHeader);
  let best: Mapping | null = null;
  for (const p of candidates) {
    const hl = matchHeaderless(p, fields, index);
    if (hl !== null) return hl;
    if (p.headerless === undefined && matchesHeaderProfile(p, names, best)) {
      best = { profile: p, headerIndex: index, columns: indexOf(names), assumptions: [] };
    }
  }
  return best;
}

function indexOf(names: readonly string[]): Map<string, number> {
  const m = new Map<string, number>();
  names.forEach((n, i) => {
    if (n !== '' && !m.has(n)) m.set(n, i);
  });
  return m;
}

const SYNONYMS = {
  date: [
    'txn date', 'transaction date', 'trans date', 'trans. date', 'trade date', 'date', 'timestamp',
    'settlement date', 'posted date', 'posting date', 'post date', 'value date', 'booking date',
    'date sold',
  ],
  txnDate: ['txn date', 'transaction date', 'trans date', 'trans. date', 'trade date', 'timestamp', 'date sold'],
  postDate: ['posted date', 'posting date', 'post date', 'settlement date'],
  reference: [
    'transaction id', 'txn id', 'sale txn id', 'fitid', 'reference id', 'id', 'tx hash', 'transaction hash',
    'reference number', 'reference', 'ref',
  ],
  description: [
    'description', 'transaction description', 'payee', 'merchant', 'name', 'memo', 'narrative', 'details', 'notes',
  ],
  amount: [
    'amount', 'transaction amount', 'amt', 'amount (usd)', 'net amount', 'total', 'usd value', 'fiat value',
    'net cash change usd', 'net usd cash change', 'proceeds box 1d', 'net proceeds box 1f',
  ],
  out: ['debit', 'debits', 'debit amount', 'withdrawal', 'withdrawals', 'withdrawal amount', 'money out', 'paid out', 'charges'],
  in: ['credit', 'credits', 'credit amount', 'deposit', 'deposits', 'deposit amount', 'money in', 'paid in', 'payments'],
  balance: ['balance', 'running balance', 'running bal.', 'running bal', 'closing balance', 'available balance'],
  type: ['type', 'transaction type', 'trans type', 'txn type', 'action', 'side'],
} as const;

function firstOf(names: readonly string[], options: readonly string[]): string | null {
  return options.find((o) => names.includes(o)) ?? null;
}

function buildGenericAssumptions(amount: string | null, out: string | null, inn: string | null, description: string): string[] {
  const amountNote = amount !== null
    ? 'the "' + amount + '" column is read as positive = money in, negative = money out; check one deposit and one payment'
    : 'the "' + (out ?? '') + '" column is read as money out and "' + (inn ?? '') + '" as money in';
  const notes = ['generic layout: no named bank profile matched, so columns were picked by header name', amountNote];
  if (description === '') notes.push('no description column was found');
  return notes;
}

function buildGenericRule(amount: string | null, out: string | null, inn: string | null): AmountRule {
  return amount !== null ? { kind: 'signed', column: amount } : { kind: 'split', out: out ?? '', in: inn ?? '' };
}

function genericLabel(names: readonly string[]): string {
  if (looksLikeOnchainHeaders(names)) return 'Generic on-chain CSV';
  if (looksLikeRealizationHeaders(names) && looksLikeCryptoHeaders(names)) return 'Generic 1099-DA CSV';
  if (looksLikeRealizationHeaders(names)) return 'Generic 1099-B CSV';
  if (looksLikeCryptoHeaders(names)) return 'Generic crypto CSV';
  if (looksLikeBrokerageHeaders(names)) return 'Generic brokerage CSV';
  return 'Generic bank CSV';
}

function genericFeed(names: readonly string[]): 'brokerage' | 'crypto' | null {
  if (looksLikeCryptoHeaders(names)) return 'crypto';
  if (looksLikeBrokerageHeaders(names)) return 'brokerage';
  return null;
}

function genericAmountColumn(names: readonly string[]): string | null {
  return feedAmountColumn(names) ?? firstOf(names, SYNONYMS.amount);
}

function genericHasAmount(amount: string | null, out: string | null, inn: string | null): boolean {
  return amount !== null || (out !== null && inn !== null);
}

function genericAssumptions(
  cols: { readonly amount: string | null; readonly out: string | null; readonly inn: string | null; readonly description: string },
  feed: 'brokerage' | 'crypto' | null,
): string[] {
  const assumptions = buildGenericAssumptions(cols.amount, cols.out, cols.inn, cols.description);
  if (feed !== null) assumptions.push(`${feed} CSV: cash amount and review memo are taken from the trade or chain columns`);
  return assumptions;
}

function onchainMapping(names: readonly string[], index: number): Mapping | null {
  if (!looksLikeOnchainHeaders(names)) return null;
  const date = firstOf(names, SYNONYMS.date);
  if (date === null) return null;
  const description = firstOf(names, SYNONYMS.description) ?? '';
  const profile: Profile = {
    id: 'generic', label: genericLabel(names), header: names.filter((n) => n !== ''), date, order: null, description,
    amount: {
      kind: 'onchain', action: 'onchain action', principal: 'swap principal usdc',
      lpFee: 'dex lp fee usdc', gasFee: 'paymaster gas fee usdc',
    },
    balance: null, txnDate: firstOf(names, SYNONYMS.txnDate), postDate: firstOf(names, SYNONYMS.postDate),
    reference: firstOf(names, SYNONYMS.reference), type: 'onchain action', feed: 'crypto',
  };
  return {
    profile, headerIndex: index, columns: indexOf(names),
    assumptions: [
      'generic layout: no named bank profile matched, so columns were picked by header name',
      'on-chain CSV: cash is the signed USDC principal after DEX LP and paymaster gas fees',
    ],
  };
}

function genericMapping(fields: readonly string[], index: number): Mapping | null {
  const names = fields.map(normalizeCsvHeader);
  const onchain = onchainMapping(names, index);
  if (onchain !== null) return onchain;
  const date = firstOf(names, SYNONYMS.date);
  const amount = genericAmountColumn(names);
  const out = firstOf(names, SYNONYMS.out);
  const inn = firstOf(names, SYNONYMS.in);
  if (date === null || !genericHasAmount(amount, out, inn)) return null;
  const description = firstOf(names, SYNONYMS.description) ?? '';
  const feed = genericFeed(names);
  const realization = looksLikeRealizationHeaders(names);
  const profile: Profile = {
    id: 'generic', label: genericLabel(names), header: names.filter((n) => n !== ''), date, order: null, description,
    amount: buildGenericRule(amount, out, inn), balance: firstOf(names, SYNONYMS.balance),
    txnDate: firstOf(names, SYNONYMS.txnDate), postDate: firstOf(names, SYNONYMS.postDate),
    reference: firstOf(names, SYNONYMS.reference), type: firstOf(names, SYNONYMS.type), feed, realization,
  };
  const assumptions = genericAssumptions({ amount, out, inn, description }, feed);
  if (realization) {
    assumptions.push('1099-B/1099-DA realization report: tax lots are read, and cash stays on the activity CSV');
  }
  return { profile, headerIndex: index, columns: indexOf(names), assumptions };
}
