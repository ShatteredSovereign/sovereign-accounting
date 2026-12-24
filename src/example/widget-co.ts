/**
 * A made-up small business for trying the tool: "Example Widget Co. (SYNTHETIC)".
 *
 * Everything is generated from a seed, so the same seed always gives the same files, the same
 * entries and the same chain head. Names are placeholders; there is no real person, company,
 * account number or tax identifier anywhere in it.
 *
 * What it builds: one year (2025) of bank statement CSVs and an owner contribution note, recorded
 * as source documents; a chart of accounts; about a hundred entries proposed by an agent with
 * citations to the statement lines, approved and posted by the owner; and the last two entries
 * left as open proposals so a new user can sign and post them.
 */
import { mkdirSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Books } from '../core/books.ts';
import type { AccountClass } from '../core/events.ts';
import { fail } from '../core/errors.ts';
import { formatMoney } from '../core/money.ts';

const PRNG_MULT = 61;
const PRNG_MOD = 4294967296;
const FEE_MIN_DOLLARS = 40;
const FEE_SPAN_DOLLARS = 180;
const REV_MIN_DOLLARS = 3000;
const REV_SPAN_DOLLARS = 7000;
const RENT_DOLLARS = 2800;
const UTIL_MIN_DOLLARS = 120;
const UTIL_SPAN_DOLLARS = 260;
const SUP_MIN_DOLLARS = 2000;
const SUP_SPAN_DOLLARS = 6000;
const STEP_MS = 60_000;

const ACCOUNTS: readonly [string, string, AccountClass][] = [
  ['1000', 'Checking account (ending 0000)', 'A'],
  ['1500', 'Equipment', 'A'],
  ['2000', 'Accounts payable', 'L'],
  ['3000', "Owner's equity", 'E'],
  ['3100', 'Owner draws', 'E'],
  ['4000', 'Sales', 'R'],
  ['5000', 'Cost of goods sold', 'X'],
  ['6100', 'Rent', 'X'],
  ['6200', 'Utilities', 'X'],
  ['6300', 'Software subscriptions', 'X'],
  ['6400', 'Office supplies', 'X'],
  ['6500', 'Bank fees', 'X'],
];

interface Txn { day: number; desc: string; cents: bigint; debit: string; credit: string; extraCite?: string }

/** Small deterministic PRNG (mulberry32). Not for security; only for repeatable fixtures. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | PRNG_MULT);
    return ((t ^ (t >>> 14)) >>> 0) / PRNG_MOD;
  };
}

function between(next: () => number, lowDollars: number, highDollars: number): bigint {
  // Whole cents from an integer range, so no fractional arithmetic touches the amounts.
  const low = lowDollars * 100;
  const span = highDollars * 100 - low;
  return BigInt(low + Math.floor(next() * span));
}

function monthTxns(month: number, next: () => number): Txn[] {
  const t: Txn[] = [];
  if (month === 1) t.push({ day: 2, desc: 'Deposit - owner contribution', cents: 2_500_000n, debit: '1000', credit: '3000', extraCite: 'owner' });
  t.push({ day: 3, desc: 'ACH Example Landlord LLC rent', cents: -180_000n, debit: '6100', credit: '1000' });
  t.push({ day: 5, desc: 'Card Placeholder Software Inc subscription', cents: -4_900n, debit: '6300', credit: '1000' });
  t.push({ day: 8, desc: 'Card Sample Office Store supplies', cents: -between(next, FEE_MIN_DOLLARS, FEE_SPAN_DOLLARS), debit: '6400', credit: '1000' });
  t.push({ day: 10, desc: `Deposit - Customer A invoice ${1000 + month * 2 - 1}`, cents: between(next, REV_MIN_DOLLARS, REV_SPAN_DOLLARS), debit: '1000', credit: '4000' });
  if (month === 3) t.push({ day: 12, desc: 'Check 101 Demo Equipment Co. workbench', cents: -420_000n, debit: '1500', credit: '1000' });
  t.push({ day: 15, desc: 'ACH Widget Parts Supply (SYNTHETIC)', cents: -between(next, 1000, RENT_DOLLARS), debit: '5000', credit: '1000' });
  t.push({ day: 18, desc: 'ACH Sample Power and Light', cents: -between(next, UTIL_MIN_DOLLARS, UTIL_SPAN_DOLLARS), debit: '6200', credit: '1000' });
  t.push({ day: 22, desc: `Deposit - Customer B invoice ${1000 + month * 2}`, cents: between(next, SUP_MIN_DOLLARS, SUP_SPAN_DOLLARS), debit: '1000', credit: '4000' });
  t.push({ day: 28, desc: 'Monthly service fee', cents: -1_500n, debit: '6500', credit: '1000' });
  if (month % 3 === 0) t.push({ day: 30, desc: 'Transfer to owner personal account', cents: -150_000n, debit: '3100', credit: '1000' });
  return t;
}

function makeClock(): () => string {
  let n = 0;
  const base = Date.UTC(2026, 0, 5, 15, 0, 0);
  return () => new Date(base + STEP_MS * n++).toISOString();
}

/** Summary counts and chain head returned after generating the synthetic Example Widget Co. books. */
export interface ExampleSummary { readonly booksPath: string; readonly posted: number; readonly open: number; readonly sources: number; readonly head: string }

/** Generates a deterministic synthetic Example Widget Co. books directory for exploration. */
export function buildExample(folder: string, options: { seed?: number } = {}): ExampleSummary {
  if (existsSync(folder) && readdirSync(folder).length > 0) fail('DUPLICATE', `${folder} already exists and is not empty`);
  const next = rng(options.seed ?? 1);
  const incoming = join(folder, 'incoming');
  mkdirSync(incoming, { recursive: true });
  const booksPath = join(folder, 'books.sqlite');
  const books = Books.create(booksPath, { name: 'Example Widget Co. (SYNTHETIC)' }, { clock: makeClock() });
  try {
    return books.batch(() => populate(books, incoming, next, booksPath));
  } finally {
    books.close();
  }
}

const MONTHS_PER_YEAR = 12;

interface MonthPopCtx {
  readonly books: Books;
  readonly incoming: string;
  readonly ownerNo: string;
  readonly month: number;
  readonly next: () => number;
}

function populateMonth(ctx: MonthPopCtx, state: { balance: bigint; pending: number[]; sources: number }): void {
  const txns = monthTxns(ctx.month, ctx.next);
  const mm = String(ctx.month).padStart(2, '0');
  const rows = ['date,description,amount,balance'];
  for (const t of txns) {
    state.balance += t.cents;
    rows.push(`2025-${mm}-${String(t.day).padStart(2, '0')},${t.desc},${formatMoney(t.cents)},${formatMoney(state.balance)}`);
  }
  const csv = join(ctx.incoming, `bank-2025-${mm}.csv`);
  writeFileSync(csv, rows.join('\n') + '\n');
  const src = ctx.books.addSource({ path: csv, provenance: 'client' }, 'pat');
  state.sources++;
  txns.forEach((t, i) => {
    const abs = t.cents < 0n ? -t.cents : t.cents;
    const extra = t.extraCite === undefined ? [] : [{ source: ctx.ownerNo, line: 2, quote: 'Owner contribution of 25000.00' }];
    const p = ctx.books.propose({
      date: `2025-${mm}-${String(t.day).padStart(2, '0')}`,
      memo: t.desc,
      lines: [{ account: t.debit, amountCents: abs }, { account: t.credit, amountCents: -abs }],
      cites: [{ source: src.displayNo, line: i + 2, quote: t.desc }, ...extra],
    }, 'ledger-agent');
    state.pending.push(p.id);
  });
}

function populate(books: Books, incoming: string, next: () => number, booksPath: string): ExampleSummary {
  books.addActor({ handle: 'pat', kind: 'human', displayName: 'Pat Example (owner, SYNTHETIC)' });
  books.addActor({ handle: 'ledger-agent', kind: 'agent', displayName: 'Example bookkeeping agent' });
  for (const [number, name, cls] of ACCOUNTS) books.addAccount({ number, name, class: cls }, 'pat');
  const ownerNote = join(incoming, 'owner-contribution.txt');
  writeFileSync(ownerNote, 'Example Widget Co. (SYNTHETIC)\nOwner contribution of 25000.00 deposited 2025-01-02 to start the business.\n');
  const owner = books.addSource({ path: ownerNote, provenance: 'client' }, 'pat');
  const state = { balance: 0n, pending: [] as number[], sources: 1 };
  for (let month = 1; month <= MONTHS_PER_YEAR; month++) {
    populateMonth({ books, incoming, ownerNo: owner.displayNo, month, next }, state);
  }
  const { pending, sources } = state;
  const open = pending.splice(-2);
  for (const id of pending) {
    const ref = `proposal:${id}`;
    books.sign({ subject: ref, role: 'approver', statement: 'Checked against the bank statement line cited.', contentHash: books.subject(ref).contentHash }, 'pat');
    books.post(id, 'pat');
  }
  return { booksPath, posted: pending.length, open: open.length, sources, head: books.head().hash };
}
