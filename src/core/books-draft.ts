/**
 * Validation helpers for Books: entry drafts, source citations, quote verification,
 * reversal targets, extraction payloads, and Ed25519 sign-off signatures.
 */
import type { KeyObject } from 'node:crypto';
import type { Actor, EntryDraft } from './books-types.ts';
import { canonicalize, type Json } from './canonical.ts';
import { fail, SaError } from './errors.ts';
import type { EntryContent, EntryKind } from './events.ts';
import { toHex } from './hash.ts';
import { assertCents, formatMoney } from './money.ts';
import { rawPublicKey, signSignoff, type SignoffIds } from './signing.ts';
import { readSourceText, TEXT_MEDIA_TYPES } from './source-docs.ts';
import { bytesOrNull, str, type Store } from './store.ts';
import * as v from './validate.ts';

const MAX_LINES = 500;
const MAX_CITES = 50;
const MAX_MEMO_CHARS = 500;
const MAX_LABEL_CHARS = 100;
const MIN_LINES = 2;
const VALID_KINDS = new Set<string>(['book', 'adjusting', 'reversing', 'opening']);

/** Cached lines of the most recently read text source document. */
export interface QuoteCache {
  readonly storedPath: string;
  readonly lines: readonly string[];
}

/** Context required to validate entry drafts and check source quotes. */
export interface DraftCheckCtx {
  readonly store: Store;
  readonly dir: string;
  quoteCache: QuoteCache | null;
}

/** Input payload for verifying and signing a human sign-off. */
export interface SignatureForInput {
  readonly store: Store;
  readonly actor: Actor;
  readonly key: KeyObject | string | undefined;
  readonly ids: SignoffIds;
  readonly contentHash: Buffer;
  readonly head: Buffer;
}

/** Computes a hex Ed25519 signature when the actor has a registered key, or returns null. */
export function signatureFor(input: SignatureForInput): string | null {
  const { store, actor, key, ids, contentHash, head } = input;
  if (!actor.hasKey) {
    if (key !== undefined) {
      fail('INVALID_INPUT', `${actor.handle} has no registered public key; register one before signing with a key`);
    }
    return null;
  }
  if (key === undefined) {
    fail('NOT_ALLOWED', `${actor.handle} has a registered key; this sign-off must be signed with it`);
  }
  const pub = store.get('SELECT pubkey FROM actors WHERE id = ?', actor.id);
  const sig = signSignoff(key, ids, contentHash, head);
  verifyMatchingKey(key, bytesOrNull(pub?.pubkey));
  return toHex(sig);
}

function verifyMatchingKey(key: KeyObject | string, expected: Buffer | null): void {
  try {
    if (expected === null || !rawPublicKey(key).equals(expected)) {
      fail('NOT_ALLOWED', 'that key does not match the one registered for this person');
    }
  } catch (err) {
    if (err instanceof SaError) throw err;
    fail('INVALID_INPUT', 'could not read the signing key');
  }
}

function checkDraftLine(store: Store, l: EntryDraft['lines'][number], index: number): {
  line: EntryContent['lines'][number];
  amount: bigint;
} {
  const label = `line ${String(index + 1)}`;
  const amount = assertCents(l.amountCents, `${label} amount`);
  if (amount === 0n) fail('INVALID_INPUT', `${label} has a zero amount`);
  const account = v.accountNumber(l.account);
  if (!store.get('SELECT id FROM accounts WHERE number = ?', account)) {
    fail('NOT_FOUND', `${label}: no account ${account}`);
  }
  const memo = v.optionalText(l.memo, `${label} memo`, MAX_MEMO_CHARS);
  return { line: { n: index + 1, account, amountCents: amount.toString(), memo }, amount };
}

function checkDraftLines(store: Store, rawLines: EntryDraft['lines']): EntryContent['lines'] {
  if (!Array.isArray(rawLines) || rawLines.length < MIN_LINES) {
    fail('UNBALANCED', 'an entry needs at least two lines');
  }
  const items: EntryDraft['lines'] = rawLines;
  if (items.length > MAX_LINES) {
    fail('INVALID_INPUT', `an entry may have at most ${String(MAX_LINES)} lines`);
  }
  let net = 0n;
  const lines = items.map((l, i) => {
    const checked = checkDraftLine(store, l, i);
    net += checked.amount;
    return checked.line;
  });
  if (net !== 0n) {
    const diff = formatMoney(net < 0n ? -net : net);
    fail('UNBALANCED', `debits and credits differ by ${diff}; an entry must balance to the cent`);
  }
  return lines;
}

function checkQuote(ctx: DraftCheckCtx, storedPath: string, line: number | null, quote: string): void {
  if (ctx.quoteCache?.storedPath !== storedPath) {
    ctx.quoteCache = { storedPath, lines: readSourceText(ctx.dir, storedPath).normalize('NFC').split(/\r?\n/) };
  }
  const lines = ctx.quoteCache.lines;
  const haystack = line === null ? lines.join('\n') : lines[line - 1];
  if (haystack?.includes(quote) !== true) {
    const where = line === null ? 'in the source' : `on line ${String(line)} of the source`;
    fail('INVALID_INPUT', `the quote does not appear ${where}`);
  }
}

function verifyTextQuote(ctx: DraftCheckCtx, storedPath: string, line: number | null, q: { quote: string; label: string }): void {
  try {
    checkQuote(ctx, storedPath, line, q.quote);
  } catch (err) {
    if (err instanceof SaError) fail(err.code, `${q.label}: ${err.message}`);
    throw err;
  }
}

function checkSingleCite(
  ctx: DraftCheckCtx,
  c: EntryDraft['cites'][number],
  index: number,
): EntryContent['cites'][number] {
  const label = `citation ${String(index + 1)}`;
  const src = ctx.store.get('SELECT media_type, stored_path FROM source_docs WHERE display_no = ?', c.source);
  if (!src) fail('NOT_FOUND', `${label}: no source ${c.source}`);
  const page = v.optionalPositiveInt(c.page, `${label} page`);
  const line = v.optionalPositiveInt(c.line, `${label} line`);
  const quote = v.optionalText(c.quote, `${label} quote`, MAX_MEMO_CHARS);
  const isText = TEXT_MEDIA_TYPES.has(str(src.media_type));
  if (isText && page !== null && page !== 1) fail('INVALID_INPUT', `${label}: a text file has only page 1`);
  if (isText && quote !== null) verifyTextQuote(ctx, str(src.stored_path), line, { quote, label });
  return { n: index + 1, source: c.source, page, line, quote, quoteChecked: isText && quote !== null };
}

function checkCites(ctx: DraftCheckCtx, cites: EntryDraft['cites']): EntryContent['cites'] {
  if (!Array.isArray(cites) || cites.length === 0) {
    fail('INVALID_INPUT', 'an entry must cite at least one source document');
  }
  const items: EntryDraft['cites'] = cites;
  if (items.length > MAX_CITES) {
    fail('INVALID_INPUT', `an entry may cite at most ${String(MAX_CITES)} sources`);
  }
  return items.map((c, i) => checkSingleCite(ctx, c, i));
}

/** Verifies that a reversing entry negates an unreversed posted entry line for line. */
export function checkReversalTarget(store: Store, entry: EntryContent): void {
  if (entry.reversesEntry === null) return;
  const r = store.get(
    'SELECT p.payload, (SELECT number FROM entries x WHERE x.reverses_entry_id = e.id) AS reversed_by FROM entries e JOIN proposals p ON p.id = e.proposal_id WHERE e.number = ?',
    entry.reversesEntry,
  );
  if (!r) fail('NOT_FOUND', `je:${String(entry.reversesEntry)} is not a posted entry`);
  if (r.reversed_by !== null) {
    fail('DUPLICATE', `je:${String(entry.reversesEntry)} was already reversed by je:${String(r.reversed_by)}`);
  }
  const original = JSON.parse(str(r.payload)) as EntryContent;
  const same = original.lines.length === entry.lines.length && original.lines.every((l, i) => {
    const m = entry.lines[i];
    return m !== undefined && m.account === l.account && BigInt(m.amountCents) === -BigInt(l.amountCents);
  });
  if (!same) fail('INVALID_INPUT', `a reversing entry must negate every line of je:${String(entry.reversesEntry)} exactly`);
}

/** Validates an EntryDraft against the chart of accounts, source citations, balance, and reversal rules. */
export function checkDraft(ctx: DraftCheckCtx, d: EntryDraft): EntryContent {
  const date = v.isoDate(d.date, 'entry date');
  const memo = v.text(d.memo, 'memo', MAX_MEMO_CHARS);
  const kind: EntryKind = d.kind ?? 'book';
  if (!VALID_KINDS.has(kind)) fail('INVALID_INPUT', 'kind must be book, adjusting, reversing or opening');
  const lines = checkDraftLines(ctx.store, d.lines);
  const cites = checkCites(ctx, d.cites);
  const reversesEntry = d.reversesEntry ?? null;
  if ((kind === 'reversing') !== (reversesEntry !== null)) {
    fail('INVALID_INPUT', 'a reversing entry must name the entry it reverses, and only a reversing entry may');
  }
  const entry: EntryContent = { date, kind, memo, reversesEntry, lines, cites };
  checkReversalTarget(ctx.store, entry);
  return entry;
}

/** Validates extraction metadata and proposal range before recording an extraction event. */
export function validateExtractionInput(input: {
  source: string;
  extractor: string;
  profile: string;
  rowCount: number;
  proposals: { first: number; last: number } | null;
  checks: Json;
}): { extractor: string; profile: string; first: number | null; last: number | null } {
  const extractor = v.text(input.extractor, 'extractor', MAX_LABEL_CHARS);
  const profile = v.text(input.profile, 'profile', MAX_LABEL_CHARS);
  if (!Number.isSafeInteger(input.rowCount) || input.rowCount < 0) {
    fail('INVALID_INPUT', 'rowCount must be a whole number of 0 or more');
  }
  canonicalize(input.checks);
  if (input.proposals === null) return { extractor, profile, first: null, last: null };
  const first = v.optionalPositiveInt(input.proposals.first, 'proposals.first');
  const last = v.optionalPositiveInt(input.proposals.last, 'proposals.last');
  if (first === null || last === null || last < first) {
    fail('INVALID_INPUT', 'proposals must have first <= last');
  }
  return { extractor, profile, first, last };
}

export { rawPublicKey } from './signing.ts';
export { storeSourceFile } from './source-docs.ts';
