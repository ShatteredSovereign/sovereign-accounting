/**
 * Recode suspense proposals and posted suspense entries onto a real GL account.
 * Original facts stay on the journal; replacements stay unposted until a human signs on a TTY.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Account, Books, EntryDraft, Proposal } from '../core/books.ts';
import { fail } from '../core/errors.ts';
import type { EntryContent } from '../core/events.ts';

/** Dedicated holding codes used when a client's own chart already claims 6900. */
const DEDICATED_SUSPENSE_NUMBERS = new Set(['6999', '9999']);
const SUSPENSE_NAME_RE = /suspense|uncategor/i;
/** Fallback suspense account created after a trial-balance import claims 6900 as a real expense. */
export const DEDICATED_SUSPENSE_NUMBER = '9999';
export const DEDICATED_SUSPENSE_NAME = 'Uncategorized Suspense';

/** True when the account is a suspense or uncategorized holding account. */
export function isSuspenseAccount(account: Pick<Account, 'number' | 'name'>): boolean {
  if (SUSPENSE_NAME_RE.test(account.name)) return true;
  return DEDICATED_SUSPENSE_NUMBERS.has(account.number);
}

/**
 * After a trial-balance import, keep a dedicated suspense account when 6900 is a real
 * named expense (for example Shop Supplies) rather than the template holding account.
 */
export function ensureDedicatedSuspenseAccount(books: Books, by: string): void {
  const claimed = books.accounts().find((a) => a.number === '6900');
  if (claimed === undefined || isSuspenseAccount(claimed)) return;
  if (books.accounts().some((a) => isSuspenseAccount(a))) return;
  if (books.accounts().some((a) => a.number === DEDICATED_SUSPENSE_NUMBER)) return;
  books.addAccount({ number: DEDICATED_SUSPENSE_NUMBER, name: DEDICATED_SUSPENSE_NAME, class: 'X' }, by);
}

/** Account numbers currently treated as suspense in these books. */
export function suspenseAccountNumbers(books: Books): ReadonlySet<string> {
  return new Set(books.accounts().filter(isSuspenseAccount).map((a) => a.number));
}

/** One suspense item a buyer can recode. */
export interface SuspenseItem {
  readonly kind: 'proposal' | 'entry';
  readonly id: number;
  readonly date: string;
  readonly memo: string;
  readonly suspenseAccounts: readonly string[];
}

/** Result of one recode action. */
export interface RecodeResult {
  readonly kind: 'proposal' | 'entry';
  readonly sourceId: number;
  readonly replacementProposalId: number;
  readonly postedEntry: number | null;
  readonly reversalEntry: number | null;
  readonly targetAccount: string;
}

function citesFrom(entry: EntryContent): EntryDraft['cites'] {
  return entry.cites.map((c) => ({
    source: c.source,
    ...(c.page === null ? {} : { page: c.page }),
    ...(c.line === null ? {} : { line: c.line }),
    ...(c.quote === null ? {} : { quote: c.quote }),
  }));
}

const UNCATEGORISED_MEMO_RE = /uncategoris[e]?d|re-code before approving|review required/i;

function cleanUncategorisedMemo(memo: string | null, target: string): string | undefined {
  if (memo === null || memo.trim() === '') return undefined;
  if (!UNCATEGORISED_MEMO_RE.test(memo)) return memo;
  const stripped = memo.replace(UNCATEGORISED_MEMO_RE, '').replace(/^[\s;:,.-]+|[\s;:,.-]+$/g, '').trim();
  return stripped === '' ? `Recoded to ${target}` : stripped;
}

function recodeMemo(original: string, sourceLabel: string, target: string): string {
  const cleaned = cleanUncategorisedMemo(original, target) ?? original;
  return `Recode ${sourceLabel}: ${cleaned}`;
}

function rewriteLines(entry: EntryContent, suspense: ReadonlySet<string>, target: string): EntryDraft['lines'] {
  if (!entry.lines.some((l) => suspense.has(l.account))) fail('INVALID_INPUT', 'entry has no suspense line to recode');
  return entry.lines.map((l) => {
    const memo = cleanUncategorisedMemo(l.memo, target);
    return {
      account: suspense.has(l.account) ? target : l.account,
      amountCents: BigInt(l.amountCents),
      ...(memo === undefined ? {} : { memo }),
    };
  });
}

function requireTarget(books: Books, target: string, suspense: ReadonlySet<string>): void {
  if (!books.accounts().some((a) => a.number === target)) fail('NOT_FOUND', `no account ${target}`);
  if (suspense.has(target)) fail('INVALID_INPUT', `target account ${target} is itself a suspense account`);
}

interface RecodeCtx {
  readonly books: Books;
  readonly target: string;
  readonly by: string;
  readonly suspense: ReadonlySet<string>;
}

function recodeOpenProposal(ctx: RecodeCtx, prop: Proposal): RecodeResult {
  const draft: EntryDraft = {
    date: prop.entry.date,
    memo: recodeMemo(prop.entry.memo, `proposal:${String(prop.id)}`, ctx.target),
    kind: prop.entry.kind,
    lines: rewriteLines(prop.entry, ctx.suspense, ctx.target),
    cites: citesFrom(prop.entry),
  };
  const replacement = ctx.books.propose(draft, ctx.by);
  ctx.books.supersedeProposal(prop.id, replacement.id, ctx.by);
  return {
    kind: 'proposal',
    sourceId: prop.id,
    replacementProposalId: replacement.id,
    postedEntry: null,
    reversalEntry: null,
    targetAccount: ctx.target,
  };
}

function recodePosted(ctx: RecodeCtx, prop: Proposal): RecodeResult {
  if (prop.postedAs === null) fail('INVALID_INPUT', `proposal:${prop.id} is not posted`);
  const reversalMemo = `Reverse je:${String(prop.postedAs)} for recode to ${ctx.target}`;
  ctx.books.propose(ctx.books.draftReversal(prop.postedAs, { date: prop.entry.date, memo: reversalMemo }), ctx.by);
  const replacement = ctx.books.propose({
    date: prop.entry.date,
    memo: recodeMemo(prop.entry.memo, `je:${String(prop.postedAs)}`, ctx.target),
    kind: prop.entry.kind,
    lines: rewriteLines(prop.entry, ctx.suspense, ctx.target),
    cites: citesFrom(prop.entry),
  }, ctx.by);
  return {
    kind: 'entry',
    sourceId: prop.postedAs,
    replacementProposalId: replacement.id,
    postedEntry: null,
    reversalEntry: null,
    targetAccount: ctx.target,
  };
}

function suspenseOn(entry: EntryContent, suspense: ReadonlySet<string>): string[] {
  return [...new Set(entry.lines.map((l) => l.account).filter((n) => suspense.has(n)))];
}

function alreadyReversed(books: Books, entryNumber: number): boolean {
  return books.proposals('all').some((p) => p.entry.reversesEntry === entryNumber);
}

function openSuspenseItems(books: Books, suspense: ReadonlySet<string>): SuspenseItem[] {
  return books.proposals('open').flatMap((p) => {
    const hits = suspenseOn(p.entry, suspense);
    return hits.length === 0 ? [] : [{ kind: 'proposal' as const, id: p.id, date: p.entry.date, memo: p.entry.memo, suspenseAccounts: hits }];
  });
}

function postedSuspenseItems(books: Books, suspense: ReadonlySet<string>): SuspenseItem[] {
  return books.proposals('posted').flatMap((p) => {
    if (p.postedAs === null || alreadyReversed(books, p.postedAs)) return [];
    const hits = suspenseOn(p.entry, suspense);
    return hits.length === 0 ? [] : [{ kind: 'entry' as const, id: p.postedAs, date: p.entry.date, memo: p.entry.memo, suspenseAccounts: hits }];
  });
}

/** Lists open suspense proposals and posted suspense entries that still need a recode. */
export function listSuspenseItems(books: Books): SuspenseItem[] {
  const suspense = suspenseAccountNumbers(books);
  return [...openSuspenseItems(books, suspense), ...postedSuspenseItems(books, suspense)];
}

/** Recodes one proposal or posted entry onto a valid GL account. */
export function recodeItem(books: Books, input: { readonly kind: 'proposal' | 'entry'; readonly id: number; readonly targetAccount: string; readonly by: string }): RecodeResult {
  const suspense = suspenseAccountNumbers(books);
  requireTarget(books, input.targetAccount, suspense);
  if (input.kind === 'proposal') {
    const prop = books.proposal(input.id);
    if (prop.postedAs !== null) fail('INVALID_INPUT', `proposal:${input.id} is already posted; recode je:${prop.postedAs}`);
    return recodeOpenProposal({ books, target: input.targetAccount, by: input.by, suspense }, prop);
  }
  const posted = books.proposals('posted').find((p) => p.postedAs === input.id);
  if (posted === undefined) fail('NOT_FOUND', `no posted entry je:${input.id}`);
  if (alreadyReversed(books, input.id)) fail('DUPLICATE', `je:${input.id} was already reversed`);
  return recodePosted({ books, target: input.targetAccount, by: input.by, suspense }, posted);
}

/** Recodes every listed suspense item whose memo matches a case-insensitive pattern. */
export function recodeByPattern(books: Books, pattern: string, targetAccount: string, by: string): RecodeResult[] {
  const needle = pattern.trim().toLowerCase();
  if (needle === '') fail('INVALID_INPUT', 'recode pattern must not be empty');
  return listSuspenseItems(books)
    .filter((item) => item.memo.toLowerCase().includes(needle))
    .map((item) => recodeItem(books, { kind: item.kind, id: item.id, targetAccount, by }));
}

/** Writes a short note file and records it as a citable source for a manual journal entry. */
export function addNoteSource(books: Books, note: string, by: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'sa-note-'));
  const path = join(dir, 'journal-note.txt');
  writeFileSync(path, `${note.trim()}\n`, 'utf8');
  return books.addSource({ path, provenance: 'firm' }, by).displayNo;
}
