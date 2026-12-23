/**
 * Books: the one object callers use. It owns a books file and its sources folder, and every write
 * goes through the same three steps: validate the request, append a journal event, apply it.
 *
 * The rules that make this an accounting tool rather than a database live here:
 * - an entry must balance in whole cents and cite at least one source document;
 * - anyone, including an agent, may propose an entry; only a human may sign, and only a human may
 *   post, and posting needs a human approver sign-off bound to the exact proposal content;
 * - nothing is edited or deleted; a mistake is corrected with a reversing entry.
 *
 * Who is "human" is whatever actor kind was registered. The core does not authenticate people;
 * see docs/security-model.md for what that does and does not protect against.
 */
import type { KeyObject } from 'node:crypto';
import { rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { canonicalize, type Json } from './canonical.ts';
import { EXTRACTION_FORMAT, HASH_SHA256, SIG_ED25519, SIG_NONE, SIGNOFF_FORMAT } from './algorithms.ts';
import { fail, SaError } from './errors.ts';
import {
  applyEvent, nextId, type AccountClass, type AccountPayload, type ActorKind, type ActorPayload, type EntryContent,
  type EntryKind, type EventType, type ExtractionPayload, type NormalSide, type PostedPayload, type ProposalPayload, type Provenance,
  type SignoffPayload, type SignRole, type SourcePayload,
} from './events.ts';
import { toHex } from './hash.ts';
import { appendEvent, readHead } from './journal.ts';
import { assertCents, formatMoney } from './money.ts';
import { formatSourceNo } from './refs.ts';
import { generalLedger, trialBalance, type LedgerAccount, type LedgerQuery, type TrialBalance } from './reports.ts';
import { rawPublicKey, signSignoff, type SignoffIds } from './signing.ts';
import { readSourceText, storeSourceFile, TEXT_MEDIA_TYPES } from './source-docs.ts';
import { subjectContent } from './subjects.ts';
import { bytesOrNull, num, numOrNull, str, Store, type Row } from './store.ts';
import * as v from './validate.ts';
import { verifyBooks, type VerifyOptions, type VerifyReport } from './verify.ts';

/** A person, agent or code identity registered in the books. hasKey is true when a public key was registered, in which case its sign-offs must carry a valid signature. */
export interface Actor { readonly id: number; readonly handle: string; readonly kind: ActorKind; readonly displayName: string; readonly hasKey: boolean }
/** An account in the chart of accounts. normal is the side that increases it: debit (D) for assets and expenses, credit (C) for liabilities, equity and revenue unless overridden. */
export interface Account { readonly id: number; readonly number: string; readonly name: string; readonly class: AccountClass; readonly normal: NormalSide }
/** A source document stored read-only in the content-addressed sources folder. displayNo is its S-0001 style number, sha256 is the hash of the exact stored bytes, and storedPath is relative to the books folder. */
export interface SourceDoc {
  readonly id: number; readonly displayNo: string; readonly sha256: string; readonly bytes: number; readonly mediaType: string;
  readonly originalName: string; readonly storedPath: string; readonly provenance: Provenance; readonly receivedAt: string; readonly receivedBy: string;
}
/** What a caller submits to propose an entry: a date (YYYY-MM-DD), a memo, balanced lines in bigint cents (positive debit, negative credit) and at least one citation of a source document. */
export interface EntryDraft {
  readonly date: string;
  readonly memo: string;
  readonly kind?: EntryKind;
  readonly reversesEntry?: number;
  readonly lines: readonly { readonly account: string; readonly amountCents: bigint; readonly memo?: string }[];
  readonly cites: readonly { readonly source: string; readonly page?: number; readonly line?: number; readonly quote?: string }[];
}
/** A proposed entry as stored. contentHash is the hash of the exact content a person signs; postedAs is the journal entry number once posted, otherwise null. */
export interface Proposal { readonly id: number; readonly entry: EntryContent; readonly contentHash: string; readonly proposedBy: string; readonly postedAs: number | null }
/** A sign-off on a subject (proposal:N or tb:DATE). contentHash binds it to the content that was signed and headHash to the chain head at signing time; signed is true when it carries a cryptographic signature. */
export interface Signoff { readonly id: number; readonly subject: string; readonly role: SignRole; readonly signer: string; readonly contentHash: string; readonly headHash: string; readonly signed: boolean }
/** What an extractor read from a source document, and the proposals it produced. */
export interface Extraction {
  readonly id: number; readonly source: string; readonly extractor: string; readonly profile: string; readonly rowCount: number;
  readonly proposals: { readonly first: number; readonly last: number } | null; readonly checks: Json;
  readonly recordedBy: string; readonly recordedAt: string;
  /** Record format, and the algorithm and hash of the exact source bytes that were read. */
  readonly extractionVer: number; readonly hashAlg: string; readonly sourceHash: string;
}
/** A posted journal entry. number is its entry number (shown as JE-0001), proposalId the proposal it came from, and totalCents the total of its debit lines. */
export interface PostedEntry { readonly number: number; readonly proposalId: number; readonly date: string; readonly kind: EntryKind; readonly memo: string; readonly totalCents: bigint }

/** Options for opening or creating books. busyTimeoutMs is how long SQLite waits for a lock held by another process before failing. */
export interface BooksOptions {
  /** Source of timestamps for journal rows. Default: the system clock. Fixed clocks make fixtures reproducible. */
  readonly clock?: () => string;
  readonly busyTimeoutMs?: number;
}

const CLASS_NORMAL: Record<AccountClass, NormalSide> = { A: 'D', X: 'D', L: 'C', E: 'C', R: 'C' };
const MAX_LINES = 500;
const MAX_CITES = 50;

/** One open set of books: a SQLite file plus its sources folder. Create with Books.create, open with Books.open, and call close when done. Every write validates the request, appends a journal event and applies it, so nothing is edited or deleted in place. */
export class Books {
  readonly path: string;
  readonly dir: string;
  private readonly store: Store;
  private readonly clock: () => string;
  /** Lines of the last text source a quote was checked against. Sources are content-addressed and
   *  read-only, so the cache can only be stale if the file was tampered with, which verify reports;
   *  it keeps proposing thousands of rows from one CSV linear instead of re-reading it per row. */
  private quoteCache: { readonly storedPath: string; readonly lines: readonly string[] } | null = null;

  private constructor(path: string, store: Store, clock: () => string) {
    this.path = path;
    this.dir = dirname(resolve(path));
    this.store = store;
    this.clock = clock;
  }

  /** Create a new books file. Refuses to overwrite an existing one. */
  static create(path: string, input: { name: string }, options: BooksOptions = {}): Books {
    const name = v.text(input.name, 'books name', 200);
    const clock = options.clock ?? defaultClock;
    const store = new Store(path, { create: true, ...busy(options), now: clock });
    const books = new Books(path, store, clock);
    const system: ActorPayload = { id: 1, handle: 'system', kind: 'code', displayName: 'sovereign-accounting', pubkey: null };
    try {
      books.record(1, 'books.created', 'books', { name, schema: 1, system });
    } catch (err) {
      // Do not leave a half-made file behind that would block a second attempt.
      store.close();
      if (path !== ':memory:') for (const f of [path, path + '-wal', path + '-shm']) rmSync(f, { force: true });
      throw err;
    }
    return books;
  }

  static open(path: string, options: BooksOptions = {}): Books {
    const clock = options.clock ?? defaultClock;
    const store = new Store(path, { ...busy(options), now: clock });
    if (readHead(store).seq === 0) {
      store.close();
      fail('SCHEMA', `${path} is not a sovereign-accounting books file (empty journal)`);
    }
    return new Books(path, store, clock);
  }

  close(): void {
    this.store.close();
  }

  /** Run several writes as one transaction: all of them are recorded, or none. */
  batch<T>(fn: () => T): T {
    return this.store.tx(fn);
  }

  get name(): string {
    const row = this.store.get("SELECT payload FROM journal WHERE seq = 1 AND type = 'books.created'");
    return row ? String((JSON.parse(str(row.payload)) as { name: unknown }).name) : '';
  }

  head(): { seq: number; hash: string } {
    const h = readHead(this.store);
    return { seq: h.seq, hash: toHex(h.hash) };
  }

  // ---- actors -------------------------------------------------------------------------------

  /** Register a person, agent or program. `by` is who registered it (default: system).
   *  A human may register an ed25519 public key; their sign-offs must then carry a signature. */
  addActor(input: { handle: string; kind: ActorKind; displayName: string; publicKey?: KeyObject | string }, by = 'system'): Actor {
    const handle = v.handle(input.handle);
    if (!['human', 'agent', 'code'].includes(input.kind)) fail('INVALID_INPUT', 'kind must be human, agent or code');
    const displayName = v.text(input.displayName, 'display name', 200);
    if (input.publicKey !== undefined && input.kind !== 'human') fail('INVALID_INPUT', 'only a human can register a signing key');
    const pubkey = input.publicKey === undefined ? null : toHex(rawPublicKey(input.publicKey));
    return this.store.tx(() => {
      const actor = this.actorRow(by);
      if (this.store.get('SELECT id FROM actors WHERE handle = ?', handle)) fail('DUPLICATE', `actor ${handle} already exists`);
      const p: ActorPayload = { id: nextId(this.store, 'actors'), handle, kind: input.kind, displayName, pubkey };
      this.record(actor.id, 'actor.added', `actor:${handle}`, p);
      return this.actor(handle);
    });
  }

  actor(handle: string): Actor {
    return this.actorRow(handle);
  }

  actors(): Actor[] {
    return this.store.all('SELECT handle FROM actors ORDER BY id').map((r) => this.actorRow(str(r.handle)));
  }

  // ---- accounts -----------------------------------------------------------------------------

  /** Add an account. The normal side defaults from the class (assets and expenses are debit-normal);
   *  pass `normal` for contra accounts such as accumulated depreciation. */
  addAccount(input: { number: string; name: string; class: AccountClass; normal?: NormalSide }, by: string): Account {
    const number = v.accountNumber(input.number);
    const name = v.text(input.name, 'account name', 200);
    if (!Object.hasOwn(CLASS_NORMAL, input.class)) fail('INVALID_INPUT', 'class must be A (asset), L (liability), E (equity), R (revenue) or X (expense)');
    const normal = input.normal ?? CLASS_NORMAL[input.class];
    if (!['D', 'C'].includes(normal)) fail('INVALID_INPUT', 'normal must be D or C');
    return this.store.tx(() => {
      const actor = this.actorRow(by);
      if (this.store.get('SELECT id FROM accounts WHERE number = ?', number)) fail('DUPLICATE', `account ${number} already exists`);
      const p: AccountPayload = { id: nextId(this.store, 'accounts'), number, name, class: input.class, normal };
      this.record(actor.id, 'account.added', `acct:${number}`, p);
      return { id: p.id, number, name, class: input.class, normal };
    });
  }

  accounts(): Account[] {
    return this.store.all('SELECT id, number, name, class, normal FROM accounts ORDER BY number').map((r) => ({
      id: num(r.id), number: str(r.number), name: str(r.name), class: str(r.class) as AccountClass, normal: str(r.normal) as NormalSide,
    }));
  }

  // ---- source documents ---------------------------------------------------------------------

  /** Copy a file into sources/ as a read-only, content-addressed source document. The original file
   *  is not changed. An exact duplicate (same bytes) is refused and names the existing document. */
  addSource(input: { path: string; provenance?: Provenance; mediaType?: string }, by: string): SourceDoc {
    const provenance = input.provenance ?? 'client';
    if (!['client', 'firm', 'third_party', 'agent_derived'].includes(provenance)) fail('INVALID_INPUT', 'provenance must be client, firm, third_party or agent_derived');
    const actor = this.actorRow(by);
    const stored = storeSourceFile(this.dir, input.path, input.mediaType);
    return this.store.tx(() => {
      const dup = this.store.get('SELECT display_no FROM source_docs WHERE sha256 = ?', stored.sha256);
      if (dup) fail('DUPLICATE', `this file is already source ${str(dup.display_no)}`);
      const id = nextId(this.store, 'source_docs');
      const p: SourcePayload = {
        id, displayNo: formatSourceNo(id), sha256: toHex(stored.sha256), bytes: stored.bytes, mediaType: stored.mediaType,
        originalName: stored.originalName, storedPath: stored.storedPath, provenance, receivedBy: actor.id,
      };
      this.record(actor.id, 'source.received', `src:${p.displayNo}`, p);
      return this.source(p.displayNo);
    });
  }

  source(displayNo: string): SourceDoc {
    const r = this.store.get(
      'SELECT s.*, a.handle FROM source_docs s JOIN actors a ON a.id = s.received_by WHERE s.display_no = ?', displayNo,
    );
    if (!r) fail('NOT_FOUND', `no source ${displayNo}`);
    return {
      id: num(r.id), displayNo: str(r.display_no), sha256: toHex(bytesOrNull(r.sha256) ?? Buffer.alloc(0)), bytes: num(r.bytes),
      mediaType: str(r.media_type), originalName: str(r.original_name), storedPath: str(r.stored_path),
      provenance: str(r.provenance) as Provenance, receivedAt: str(r.received_at), receivedBy: str(r.handle),
    };
  }

  sources(): SourceDoc[] {
    return this.store.all('SELECT display_no FROM source_docs ORDER BY id').map((r) => this.source(str(r.display_no)));
  }

  /** The source document with exactly these bytes (sha-256 as hex), or null if the books do not have it. */
  sourceBySha256(hex: string): SourceDoc | null {
    if (!/^[0-9a-f]{64}$/.test(hex)) fail('INVALID_INPUT', 'sha256 must be 64 lowercase hex characters');
    const r = this.store.get('SELECT display_no FROM source_docs WHERE sha256 = ?', Buffer.from(hex, 'hex'));
    return r ? this.source(str(r.display_no)) : null;
  }

  /** Sources that arrived under this original file name (used to flag a possible revision). */
  sourcesNamed(originalName: string): SourceDoc[] {
    return this.store.all('SELECT display_no FROM source_docs WHERE original_name = ? ORDER BY id', originalName).map((r) => this.source(str(r.display_no)));
  }

  // ---- extractions --------------------------------------------------------------------------

  /** Record what an extractor read from a source and which proposals it made. Any actor may record
   *  one; it is evidence of work done, not a decision, so it needs no sign-off. */
  recordExtraction(input: {
    source: string; extractor: string; profile: string; rowCount: number;
    proposals: { first: number; last: number } | null; checks: Json;
  }, by: string): Extraction {
    const extractor = v.text(input.extractor, 'extractor', 100);
    const profile = v.text(input.profile, 'profile', 100);
    if (!Number.isSafeInteger(input.rowCount) || input.rowCount < 0) fail('INVALID_INPUT', 'rowCount must be a whole number of 0 or more');
    canonicalize(input.checks);
    return this.store.tx(() => {
      const actor = this.actorRow(by);
      const src = this.source(input.source);
      const range = input.proposals;
      if (range !== null) {
        if (!(range.first >= 1 && range.first <= range.last)) fail('INVALID_INPUT', 'proposal range must have first <= last');
        for (const id of [range.first, range.last]) this.proposal(id);
      }
      const p: ExtractionPayload = {
        id: nextId(this.store, 'extractions'), sourceDocId: src.id, extractor, profile, rowCount: input.rowCount,
        firstProposalId: range?.first ?? null, lastProposalId: range?.last ?? null, checks: input.checks, recordedBy: actor.id,
        extractionVer: EXTRACTION_FORMAT, hashAlg: HASH_SHA256, sourceHash: src.sha256,
      };
      this.record(actor.id, 'extraction.recorded', `src:${src.displayNo}`, p);
      return this.extractionRow(p.id);
    });
  }

  /** Extractions, oldest first; pass a source number (S-0001) for just that document. */
  extractions(source?: string): Extraction[] {
    const rows = source === undefined
      ? this.store.all('SELECT id FROM extractions ORDER BY id')
      : this.store.all('SELECT x.id FROM extractions x JOIN source_docs s ON s.id = x.source_doc_id WHERE s.display_no = ? ORDER BY x.id', source);
    return rows.map((r) => this.extractionRow(num(r.id)));
  }

  private extractionRow(id: number): Extraction {
    const r = this.store.get(
      `SELECT x.*, s.display_no, a.handle, j.ts FROM extractions x JOIN source_docs s ON s.id = x.source_doc_id
       JOIN actors a ON a.id = x.recorded_by JOIN journal j ON j.seq = x.journal_seq WHERE x.id = ?`, id,
    ) as Row;
    const first = numOrNull(r.first_proposal_id);
    const last = numOrNull(r.last_proposal_id);
    return {
      id, source: str(r.display_no), extractor: str(r.extractor), profile: str(r.profile), rowCount: num(r.row_count),
      proposals: first === null || last === null ? null : { first, last }, checks: JSON.parse(str(r.checks)) as Json,
      recordedBy: str(r.handle), recordedAt: str(r.ts),
      extractionVer: num(r.extraction_ver), hashAlg: str(r.hash_alg), sourceHash: toHex(bytesOrNull(r.source_hash) ?? Buffer.alloc(0)),
    };
  }

  // ---- proposals, sign-offs, posting --------------------------------------------------------

  /** Propose an entry. Any actor may propose; nothing reaches the books until a human approves
   *  it with `sign` and posts it with `post`. */
  propose(draft: EntryDraft, by: string): Proposal {
    return this.store.tx(() => {
      const actor = this.actorRow(by);
      const entry = this.checkDraft(draft);
      const p: ProposalPayload = { id: nextId(this.store, 'proposals'), kind: 'entry', entry, proposedBy: actor.id };
      this.record(actor.id, 'proposal.created', `proposal:${p.id}`, p);
      return this.proposal(p.id);
    });
  }

  proposal(id: number): Proposal {
    const r = this.store.get(
      `SELECT p.id, p.payload, p.payload_sha, a.handle, e.number FROM proposals p JOIN actors a ON a.id = p.proposed_by
       LEFT JOIN entries e ON e.proposal_id = p.id WHERE p.id = ?`, id,
    );
    if (!r) fail('NOT_FOUND', `no proposal:${id}`);
    return {
      id: num(r.id), entry: JSON.parse(str(r.payload)) as EntryContent, contentHash: toHex(bytesOrNull(r.payload_sha) ?? Buffer.alloc(0)),
      proposedBy: str(r.handle), postedAs: numOrNull(r.number),
    };
  }

  proposals(filter: 'open' | 'posted' | 'all' = 'open'): Proposal[] {
    const where = { open: 'WHERE e.id IS NULL', posted: 'WHERE e.id IS NOT NULL', all: '' }[filter];
    return this.store
      .all(`SELECT p.id FROM proposals p LEFT JOIN entries e ON e.proposal_id = p.id ${where} ORDER BY p.id`)
      .map((r) => this.proposal(num(r.id)));
  }

  /** A draft that exactly undoes a posted entry, for the caller to propose. */
  draftReversal(entryNumber: number, input: { date: string; memo?: string }): EntryDraft {
    const r = this.store.get('SELECT p.payload FROM entries e JOIN proposals p ON p.id = e.proposal_id WHERE e.number = ?', entryNumber);
    if (!r) fail('NOT_FOUND', `no entry je:${entryNumber}`);
    const original = JSON.parse(str(r.payload)) as EntryContent;
    return {
      date: input.date,
      memo: input.memo ?? `Reverses je:${entryNumber}: ${original.memo}`.slice(0, 500),
      kind: 'reversing',
      reversesEntry: entryNumber,
      lines: original.lines.map((l) => ({ account: l.account, amountCents: -BigInt(l.amountCents), ...(l.memo === null ? {} : { memo: l.memo }) })),
      cites: original.cites.map((c) => ({ source: c.source, ...(c.page === null ? {} : { page: c.page }), ...(c.line === null ? {} : { line: c.line }) })),
    };
  }

  /** The exact content a sign-off on `subject` would be bound to, and its hash. */
  subject(subject: string): { ref: string; content: Json; contentHash: string } {
    const s = subjectContent(this.store, subject);
    return { ref: s.ref, content: s.content, contentHash: toHex(s.contentHash) };
  }

  /**
   * Record a human sign-off on a subject. `contentHash` must be the hash the person was shown
   * (from `subject()`); if the content changed in between, the sign-off is refused rather than
   * silently binding to something they did not see. Agents and programs are refused.
   */
  sign(input: { subject: string; role: SignRole; statement: string; contentHash: string; privateKey?: KeyObject | string }, by: string): Signoff {
    if (!['preparer', 'reviewer', 'approver'].includes(input.role)) fail('INVALID_INPUT', 'role must be preparer, reviewer or approver');
    const statement = v.text(input.statement, 'statement', 1000);
    return this.store.tx(() => {
      const actor = this.actorRow(by);
      if (actor.kind !== 'human') fail('NOT_ALLOWED', `${actor.handle} is registered as ${actor.kind}, not human; only humans sign`);
      const s = subjectContent(this.store, input.subject);
      if (toHex(s.contentHash) !== input.contentHash.toLowerCase()) {
        fail('CONFLICT', `${input.subject} is not the content you were shown (hash changed); review it again before signing`);
      }
      const dup = this.store.get('SELECT id FROM signoffs WHERE subject_ref = ? AND content_hash = ? AND role = ? AND actor_id = ?', s.ref, s.contentHash, input.role, actor.id);
      if (dup) fail('DUPLICATE', `${actor.handle} already signed ${s.ref} as ${input.role} (sig:${num(dup.id)})`);
      const head = readHead(this.store).hash;
      const ids = { signoffVer: SIGNOFF_FORMAT, hashAlg: HASH_SHA256, sigAlg: actor.hasKey ? SIG_ED25519 : SIG_NONE };
      const signature = this.signatureFor(actor, input.privateKey, ids, s.contentHash, head);
      const p: SignoffPayload = {
        id: nextId(this.store, 'signoffs'), subjectRef: s.ref, contentHash: toHex(s.contentHash), role: input.role,
        actorId: actor.id, statement, headHash: toHex(head), signature, ...ids,
      };
      this.record(actor.id, 'signoff.added', `sig:${p.id}`, p);
      return { id: p.id, subject: s.ref, role: input.role, signer: actor.handle, contentHash: p.contentHash, headHash: p.headHash, signed: signature !== null };
    });
  }

  /** Sign-offs on a subject, each marked current (still matches) or not. */
  signoffs(subject: string): (Signoff & { current: boolean; statement: string; signedAt: string })[] {
    const current = toHex(subjectContent(this.store, subject).contentHash);
    return this.store
      .all('SELECT s.*, a.handle FROM signoffs s JOIN actors a ON a.id = s.actor_id WHERE s.subject_ref = ? ORDER BY s.id', subject)
      .map((r) => {
        const contentHash = toHex(bytesOrNull(r.content_hash) ?? Buffer.alloc(0));
        return {
          id: num(r.id), subject, role: str(r.role) as SignRole, signer: str(r.handle), contentHash,
          headHash: toHex(bytesOrNull(r.head_hash) ?? Buffer.alloc(0)), signed: r.signature !== null,
          current: contentHash === current, statement: str(r.statement), signedAt: str(r.signed_at),
        };
      });
  }

  /** Post an approved proposal to the books. Needs a human poster and a human approver sign-off
   *  bound to the proposal's exact content. */
  post(proposalId: number, by: string): PostedEntry {
    return this.store.tx(() => {
      const actor = this.actorRow(by);
      if (actor.kind !== 'human') fail('NOT_ALLOWED', `${actor.handle} is registered as ${actor.kind}, not human; only humans post entries`);
      const prop = this.proposal(proposalId);
      if (prop.postedAs !== null) fail('DUPLICATE', `proposal:${proposalId} was already posted as je:${prop.postedAs}`);
      const sig = this.store.get(
        `SELECT s.id FROM signoffs s JOIN actors a ON a.id = s.actor_id JOIN proposals p ON p.id = ?1
         WHERE s.subject_ref = ?2 AND s.role = 'approver' AND a.kind = 'human' AND s.content_hash = p.payload_sha ORDER BY s.id DESC LIMIT 1`,
        proposalId, `proposal:${proposalId}`,
      );
      if (!sig) fail('NOT_ALLOWED', `proposal:${proposalId} has no human approver sign-off; sign it first`);
      this.checkReversalTarget(prop.entry);
      const id = nextId(this.store, 'entries');
      const p: PostedPayload = { id, number: id, proposalId, signoffId: num(sig.id), postedBy: actor.id };
      this.record(actor.id, 'entry.posted', `je:${id}`, p);
      const total = prop.entry.lines.reduce((t, l) => (BigInt(l.amountCents) > 0n ? t + BigInt(l.amountCents) : t), 0n);
      return { number: id, proposalId, date: prop.entry.date, kind: prop.entry.kind, memo: prop.entry.memo, totalCents: total };
    });
  }

  // ---- reports and checks -------------------------------------------------------------------

  trialBalance(input: { asOf?: string } = {}): TrialBalance {
    return trialBalance(this.store, input.asOf ?? null);
  }

  generalLedger(query: LedgerQuery = {}): LedgerAccount[] {
    if (query.account !== undefined && !this.store.get('SELECT id FROM accounts WHERE number = ?', query.account)) {
      fail('NOT_FOUND', `no account ${query.account}`);
    }
    return generalLedger(this.store, query);
  }

  verify(options: Omit<VerifyOptions, 'booksDir'> = {}): VerifyReport {
    return verifyBooks(this.store, { ...options, booksDir: this.dir });
  }

  status(): { name: string; head: { seq: number; hash: string }; actors: number; accounts: number; sources: number; openProposals: number; entries: number } {
    const count = (sql: string): number => num(this.store.get(sql)?.n);
    return {
      name: this.name,
      head: this.head(),
      actors: count('SELECT count(*) AS n FROM actors'),
      accounts: count('SELECT count(*) AS n FROM accounts'),
      sources: count('SELECT count(*) AS n FROM source_docs'),
      openProposals: count('SELECT count(*) AS n FROM proposals p WHERE NOT EXISTS (SELECT 1 FROM entries e WHERE e.proposal_id = p.id)'),
      entries: count('SELECT count(*) AS n FROM entries'),
    };
  }

  // ---- internals ----------------------------------------------------------------------------

  private record(actorId: number, type: EventType, ref: string, payload: Json): void {
    this.store.tx(() => {
      const ts = v.isoTimestamp(this.clock());
      const { seq } = appendEvent(this.store, { ts, actorId, type, ref, payload });
      applyEvent(this.store, seq, ts, type, payload);
    });
  }

  private actorRow(handle: string): Actor {
    const r = this.store.get('SELECT id, handle, kind, display_name, pubkey FROM actors WHERE handle = ?', handle);
    if (!r) fail('NOT_FOUND', `no actor "${handle}"; add one with: sa actor add`);
    return { id: num(r.id), handle: str(r.handle), kind: str(r.kind) as ActorKind, displayName: str(r.display_name), hasKey: r.pubkey !== null };
  }

  private signatureFor(actor: Actor, key: KeyObject | string | undefined, ids: SignoffIds, contentHash: Buffer, head: Buffer): string | null {
    if (!actor.hasKey) {
      if (key !== undefined) fail('INVALID_INPUT', `${actor.handle} has no registered public key; register one before signing with a key`);
      return null;
    }
    if (key === undefined) fail('NOT_ALLOWED', `${actor.handle} has a registered key; this sign-off must be signed with it`);
    const pub = this.store.get('SELECT pubkey FROM actors WHERE id = ?', actor.id);
    const sig = signSignoff(key, ids, contentHash, head);
    const expected = bytesOrNull(pub?.pubkey);
    try {
      if (expected === null || !rawPublicKey(key).equals(expected)) fail('NOT_ALLOWED', 'that key does not match the one registered for this person');
    } catch (err) {
      if (err instanceof SaError) throw err;
      fail('INVALID_INPUT', 'could not read the signing key');
    }
    return toHex(sig);
  }

  private checkDraft(d: EntryDraft): EntryContent {
    const date = v.isoDate(d.date, 'entry date');
    const memo = v.text(d.memo, 'memo', 500);
    const kind = d.kind ?? 'book';
    if (!['book', 'adjusting', 'reversing', 'opening'].includes(kind)) fail('INVALID_INPUT', 'kind must be book, adjusting, reversing or opening');
    if (!isList(d.lines) || d.lines.length < 2) fail('UNBALANCED', 'an entry needs at least two lines');
    if (d.lines.length > MAX_LINES) fail('INVALID_INPUT', `an entry may have at most ${MAX_LINES} lines`);
    let net = 0n;
    const lines = d.lines.map((l, i) => {
      const amount = assertCents(l.amountCents, `line ${i + 1} amount`);
      if (amount === 0n) fail('INVALID_INPUT', `line ${i + 1} has a zero amount`);
      const account = v.accountNumber(l.account);
      if (!this.store.get('SELECT id FROM accounts WHERE number = ?', account)) fail('NOT_FOUND', `line ${i + 1}: no account ${account}`);
      net += amount;
      return { n: i + 1, account, amountCents: amount.toString(), memo: v.optionalText(l.memo, `line ${i + 1} memo`, 500) };
    });
    if (net !== 0n) fail('UNBALANCED', `debits and credits differ by ${formatMoney(net < 0n ? -net : net)}; an entry must balance to the cent`);
    const cites = this.checkCites(d.cites);
    const reversesEntry = d.reversesEntry ?? null;
    const entry: EntryContent = { date, kind, memo, reversesEntry, lines, cites };
    if ((kind === 'reversing') !== (reversesEntry !== null)) fail('INVALID_INPUT', 'a reversing entry must name the entry it reverses, and only a reversing entry may');
    this.checkReversalTarget(entry);
    return entry;
  }

  private checkCites(cites: EntryDraft['cites']): EntryContent['cites'] {
    if (!isList(cites) || cites.length === 0) fail('INVALID_INPUT', 'an entry must cite at least one source document');
    if (cites.length > MAX_CITES) fail('INVALID_INPUT', `an entry may cite at most ${MAX_CITES} sources`);
    return cites.map((c, i) => {
      const label = `citation ${i + 1}`;
      const src = this.store.get('SELECT media_type, stored_path FROM source_docs WHERE display_no = ?', c.source);
      if (!src) fail('NOT_FOUND', `${label}: no source ${c.source}`);
      const page = v.optionalPositiveInt(c.page, `${label} page`);
      const line = v.optionalPositiveInt(c.line, `${label} line`);
      const quote = v.optionalText(c.quote, `${label} quote`, 500);
      const isText = TEXT_MEDIA_TYPES.has(str(src.media_type));
      if (isText && page !== null && page !== 1) fail('INVALID_INPUT', `${label}: a text file has only page 1`);
      if (isText && quote !== null) this.checkQuote(str(src.stored_path), line, quote, label);
      return { n: i + 1, source: c.source, page, line, quote, quoteChecked: isText && quote !== null };
    });
  }

  /** For text sources the quote must really be there, on the cited line if one is given. PDF and
   *  image quotes cannot be checked until text extraction arrives, and are recorded as unchecked. */
  private checkQuote(storedPath: string, line: number | null, quote: string, label: string): void {
    if (this.quoteCache?.storedPath !== storedPath) {
      this.quoteCache = { storedPath, lines: readSourceText(this.dir, storedPath).normalize('NFC').split(/\r?\n/) };
    }
    const lines = this.quoteCache.lines;
    const haystack = line === null ? lines.join('\n') : lines[line - 1];
    if (haystack?.includes(quote) !== true) {
      fail('INVALID_INPUT', `${label}: the quote does not appear ${line === null ? 'in the source' : `on line ${line} of the source`}`);
    }
  }

  private checkReversalTarget(entry: EntryContent): void {
    if (entry.reversesEntry === null) return;
    const r = this.store.get(
      'SELECT p.payload, (SELECT number FROM entries x WHERE x.reverses_entry_id = e.id) AS reversed_by FROM entries e JOIN proposals p ON p.id = e.proposal_id WHERE e.number = ?',
      entry.reversesEntry,
    );
    if (!r) fail('NOT_FOUND', `je:${entry.reversesEntry} is not a posted entry`);
    if (r.reversed_by !== null) fail('DUPLICATE', `je:${entry.reversesEntry} was already reversed by je:${String(r.reversed_by)}`);
    const original = JSON.parse(str(r.payload)) as EntryContent;
    const same = original.lines.length === entry.lines.length && original.lines.every((l, i) => {
      const m = entry.lines[i];
      return m !== undefined && m.account === l.account && BigInt(m.amountCents) === -BigInt(l.amountCents);
    });
    if (!same) fail('INVALID_INPUT', `a reversing entry must negate every line of je:${entry.reversesEntry} exactly`);
  }
}

/** Runtime check for JavaScript callers; written as a function so it does not narrow the type. */
function isList(value: unknown): boolean {
  return Array.isArray(value);
}

function defaultClock(): string {
  return new Date().toISOString();
}

function busy(options: BooksOptions): { busyTimeoutMs?: number } {
  return options.busyTimeoutMs === undefined ? {} : { busyTimeoutMs: options.busyTimeoutMs };
}
