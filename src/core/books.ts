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
import type { Json } from './canonical.ts';
import { EXTRACTION_FORMAT, HASH_SHA256, SIG_ED25519, SIG_NONE, SIGNOFF_FORMAT, toHex } from './hash.ts';
import { fail } from './errors.ts';
import { addAccountOnBooks, checkDraft, checkReversalTarget, configureBooks, rawPublicKey, renameAccountOnBooks, signatureFor, storeSourceFile, validateExtractionInput, type AccountAdminHost, type QuoteCache } from './books-draft.ts';
import { appendEvent, accountHasPostings, assertProposalReadyToPost, assertProposalReadyToSupersede, buildReversalDraft, formatSourceNo, generalLedger, listAccounts, listActors, listProposalIds, listSignoffs, periodTrialBalance, proposalIsSuperseded, readActorByHandle, readBooksStatus, readConfiguredEntityType, readExtractionRow, readHead, readProposal, readSource, readSourceBySha256, subjectContent, trialBalance, type Account, type Actor, type BooksOptions, type EntryDraft, type Extraction, type LedgerAccount, type LedgerQuery, type PostedEntry, type Proposal, type Signoff, type SourceDoc, type TrialBalance } from './books-queries.ts';
import { assertBooksPeriodAllows, closeBooksPeriod, readPeriodLockState, reopenBooksPeriod, type PeriodLockState } from './books-lock.ts';
import {
  attachPacket,
  booksCloseExceptions,
  booksPacket,
  checkProposeGuardrails,
  readAttachedPacket,
  finalizeYearEndClose,
  importAjeV1,
  planBooksYearEndClose,
  proposeYearEndClose,
  redactForModel,
  stageAutoReversal,
  type CloseHost,
  type ProposeCloseFlags,
} from './books-close.ts';
import type { CloseExceptionReport } from './close-exceptions.ts';
import type { CloseGuardrailOptions } from './close-guardrails.ts';
import type { TxnPacketRecord } from './txn-packet.ts';
import type { YearEndClosePlan } from './year-end-close.ts';
import type { PacketRedactScope } from './packet-redact.ts';
import { verifyBooks, type VerifyOptions, type VerifyReport } from './verify.ts';
import {
  applyEvent, nextId, type AccountClass, type ActorKind, type ActorPayload, type EventType, type ExtractionPayload, type NormalSide, type PostedPayload, type ProposalPayload, type Provenance,
  type ProposalSupersededPayload, type SignoffPayload, type SignRole, type SourcePayload,
} from './events.ts';
import { num, str, Store } from './store.ts';
import * as v from './validate.ts';

export type { Account, Actor, BooksOptions, EntryDraft, Extraction, PostedEntry, Proposal, Signoff, SourceDoc } from './books-queries.ts';

/** One open set of books: a SQLite file plus its sources folder. Create with Books.create, open with Books.open, and call close when done. Every write validates the request, appends a journal event and applies it, so nothing is edited or deleted in place. */
export class Books {
  readonly path: string;
  readonly dir: string;
  private readonly store: Store;
  private readonly clock: () => string;
  private readonly closeGuardrails: CloseGuardrailOptions;
  /** Lines of the last text source a quote was checked against. Sources are content-addressed and
   *  read-only, so the cache can only be stale if the file was tampered with, which verify reports;
   *  it keeps proposing thousands of rows from one CSV linear instead of re-reading it per row. */
  private quoteCache: QuoteCache | null = null;

  private constructor(path: string, store: Store, clock: () => string, closeGuardrails: CloseGuardrailOptions) {
    this.path = path;
    this.dir = dirname(resolve(path));
    this.store = store;
    this.clock = clock;
    this.closeGuardrails = closeGuardrails;
  }

  /** Create a new books file. Refuses to overwrite an existing one. */
  static create(path: string, input: { name: string }, options: BooksOptions = {}): Books {
    const name = v.text(input.name, 'books name', 200);
    const clock = options.clock ?? defaultClock;
    const store = new Store(path, { create: true, ...busy(options), now: clock });
    const books = new Books(path, store, clock, options.closeGuardrails ?? {});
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
    return new Books(path, store, clock, options.closeGuardrails ?? {});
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

  /** Entity type recorded by the latest books.configured event, or null when none was stored. */
  get entityType(): string | null { return readConfiguredEntityType(this.store); }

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
    return listActors(this.store);
  }

  // ---- accounts -----------------------------------------------------------------------------

  /** Add an account. The normal side defaults from the class (assets and expenses are debit-normal);
   *  pass `normal` for contra accounts such as accumulated depreciation. */
  addAccount(input: { number: string; name: string; class: AccountClass; normal?: NormalSide }, by: string): Account {
    return addAccountOnBooks(this.accountAdmin(), input, by);
  }

  accounts(): Account[] {
    return listAccounts(this.store);
  }

  /** True when the account already has posted ledger lines. */
  accountHasPostings(number: string): boolean { return accountHasPostings(this.store, v.accountNumber(number)); }

  /** Record a display-name override; reports read the latest rename. */
  renameAccount(number: string, name: string, by: string): Account {
    return renameAccountOnBooks(this.accountAdmin(), number, name, by);
  }

  /** Record the applied COA template and entity type on the journal. */
  configure(input: { templateId: string; entityType: string }, by: string): void {
    configureBooks(this.accountAdmin(), input, by);
  }

  private accountAdmin(): AccountAdminHost {
    return {
      store: this.store,
      actorId: (handle) => this.actorRow(handle).id,
      record: (id, type, ref, payload) => { this.record(id, type, ref, payload); },
    };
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
    return readSource(this.store, displayNo);
  }

  sources(): SourceDoc[] {
    return this.store.all('SELECT display_no FROM source_docs ORDER BY id').map((r) => this.source(str(r.display_no)));
  }

  /** The source document with exactly these bytes (sha-256 as hex), or null if the books do not have it. */
  sourceBySha256(hex: string): SourceDoc | null { return readSourceBySha256(this.store, hex); }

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
    const valid = validateExtractionInput(input);
    return this.store.tx(() => {
      const actor = this.actorRow(by);
      const src = this.source(input.source);
      if (valid.first !== null && valid.last !== null) {
        for (const id of [valid.first, valid.last]) this.proposal(id);
      }
      const p: ExtractionPayload = {
        id: nextId(this.store, 'extractions'), sourceDocId: src.id, extractor: valid.extractor, profile: valid.profile, rowCount: input.rowCount,
        firstProposalId: valid.first, lastProposalId: valid.last, checks: input.checks, recordedBy: actor.id,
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
    return readExtractionRow(this.store, id);
  }

  // ---- proposals, sign-offs, posting --------------------------------------------------------

  /** Propose an entry. Any actor may propose; nothing reaches the books until a human approves
   *  it with `sign` and posts it with `post`. */
  propose(draft: EntryDraft, by: string): Proposal {
    return this.store.tx(() => {
      const actor = this.actorRow(by);
      const flags = proposeFlags(draft);
      const guard = checkProposeGuardrails(this.closeHost(), draft, flags);
      const draftCtx = { store: this.store, dir: this.dir, quoteCache: this.quoteCache };
      const entry = checkDraft(draftCtx, draft);
      this.quoteCache = draftCtx.quoteCache;
      assertBooksPeriodAllows(this.store, entry.date, entry.kind);
      const proposalId = nextId(this.store, 'proposals');
      const packet = attachPacket(this.closeHost(), proposalId, entry.date, entry.cites.map((c) => c.source), draft, by, flags);
      const p: ProposalPayload = { id: proposalId, kind: 'entry', entry, proposedBy: actor.id, packet };
      this.record(actor.id, 'proposal.created', `proposal:${p.id}`, p as unknown as Json);
      const proposal = this.proposal(p.id);
      const attached = readAttachedPacket(this.store, proposal.id, guard.warnings);
      return { ...proposal, packetId: attached.packet.packetId, dateWarnings: attached.warnings };
    });
  }

  proposal(id: number): Proposal {
    return readProposal(this.store, id);
  }

  proposals(filter: 'open' | 'posted' | 'all' = 'open'): Proposal[] { return listProposalIds(this.store, filter).map((id) => this.proposal(id)); }

  /** Records that a recode replaced an unposted proposal. Nothing is deleted. */
  supersedeProposal(proposalId: number, replacementId: number, by: string): void {
    this.store.tx(() => {
      const actor = this.actorRow(by);
      assertProposalReadyToSupersede(this.proposal(proposalId), proposalIsSuperseded(this.store, proposalId));
      this.proposal(replacementId);
      const payload: ProposalSupersededPayload = { proposalId, replacementId, actorId: actor.id };
      this.record(actor.id, 'proposal.superseded', `proposal:${proposalId}`, payload);
    });
  }

  /** A draft that exactly undoes a posted entry, for the caller to propose. */
  draftReversal(entryNumber: number, input: { date: string; memo?: string }): EntryDraft {
    return buildReversalDraft(this.store, entryNumber, input);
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
      const s = this.verifiedSubject(input.subject, input.contentHash.toLowerCase());
      const dup = this.store.get('SELECT id FROM signoffs WHERE subject_ref = ? AND content_hash = ? AND role = ? AND actor_id = ?', s.ref, s.contentHash, input.role, actor.id);
      if (dup) fail('DUPLICATE', `${actor.handle} already signed ${s.ref} as ${input.role} (sig:${num(dup.id)})`);
      const head = readHead(this.store).hash;
      const ids = { signoffVer: SIGNOFF_FORMAT, hashAlg: HASH_SHA256, sigAlg: actor.hasKey ? SIG_ED25519 : SIG_NONE };
      const signature = signatureFor({ store: this.store, actor, key: input.privateKey, ids, contentHash: s.contentHash, head });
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
    return listSignoffs(this.store, subject, toHex(subjectContent(this.store, subject).contentHash));
  }

  /** Post an approved proposal to the books. Needs a human poster and a human approver sign-off
   *  bound to the proposal's exact content. */
  post(proposalId: number, by: string): PostedEntry {
    return this.store.tx(() => {
      const actor = this.actorRow(by);
      if (actor.kind !== 'human') fail('NOT_ALLOWED', `${actor.handle} is registered as ${actor.kind}, not human; only humans post entries`);
      const prop = this.proposal(proposalId);
      assertProposalReadyToPost(prop, proposalIsSuperseded(this.store, proposalId));
      const sig = this.store.get(
        `SELECT s.id FROM signoffs s JOIN actors a ON a.id = s.actor_id JOIN proposals p ON p.id = ?1
         WHERE s.subject_ref = ?2 AND s.role = 'approver' AND a.kind = 'human' AND s.content_hash = p.payload_sha ORDER BY s.id DESC LIMIT 1`,
        proposalId, `proposal:${proposalId}`,
      );
      if (!sig) fail('NOT_ALLOWED', `proposal:${proposalId} has no human approver sign-off; sign it first`);
      checkReversalTarget(this.store, prop.entry);
      assertBooksPeriodAllows(this.store, prop.entry.date, prop.entry.kind);
      const id = nextId(this.store, 'entries');
      const p: PostedPayload = { id, number: id, proposalId, signoffId: num(sig.id), postedBy: actor.id };
      this.record(actor.id, 'entry.posted', `je:${id}`, p);
      stageAutoReversal(this.closeHost(), proposalId, by);
      const total = prop.entry.lines.reduce((t, l) => (BigInt(l.amountCents) > 0n ? t + BigInt(l.amountCents) : t), 0n);
      return { number: id, proposalId, date: prop.entry.date, kind: prop.entry.kind, memo: prop.entry.memo, totalCents: total };
    });
  }

  // ---- reports and checks -------------------------------------------------------------------

  trialBalance(input: { asOf?: string } = {}): TrialBalance {
    return trialBalance(this.store, input.asOf ?? null);
  }

  /** Trial balance of posted entries dated from `from` through `to` inclusive. */
  periodTrialBalance(input: { from: string; to: string }): TrialBalance {
    return periodTrialBalance(this.store, input.from, input.to);
  }

  /** Current Prior-Year Hard Lock / period-close state reconstructed from the journal. */
  periodLock(): PeriodLockState {
    return readPeriodLockState(this.store);
  }

  /**
   * Close books through an ISO date. Only a human may lock. The close is append-only
   * and never moves backwards; ordinary book/opening entries on or before the cutoff are refused.
   */
  closePeriod(input: { throughDate: string; reason: string }, by: string): PeriodLockState {
    return this.store.tx(() => closeBooksPeriod({
      store: this.store, actor: this.actorRow(by), clock: this.clock,
      record: (id, type, ref, payload) => { this.record(id, type, ref, payload); },
    }, input));
  }

  /** Reopen a closed period back to an earlier cutoff (or fully open). Human-only, append-only. */
  reopenPeriod(input: { newClosedThrough: string | null; reason: string }, by: string): PeriodLockState {
    return this.store.tx(() => reopenBooksPeriod({
      store: this.store, actor: this.actorRow(by), clock: this.clock,
      record: (id, type, ref, payload) => { this.record(id, type, ref, payload); },
    }, input));
  }

  /** Packet bound to a proposal, or null for books written before packets existed. */
  packet(proposalId: number): TxnPacketRecord | null {
    return booksPacket(this.store, proposalId);
  }

  /** Plan a year-end close for an arbitrary through-date. Does not lock the period. */
  planYearEndClose(input: { throughDate: string; retainedEarningsAccount?: string }): YearEndClosePlan {
    return planBooksYearEndClose(this.closeHost(), input);
  }

  /** Propose the balanced closing entry. A human still signs and posts it. */
  proposeYearEndClose(
    input: { throughDate: string; retainedEarningsAccount?: string; source?: string },
    by: string,
  ): { plan: YearEndClosePlan; proposal: Proposal | null; source: string | null } {
    return this.store.tx(() => proposeYearEndClose(this.closeHost(), input, by));
  }

  /** Record the milestone snapshot and lock through `throughDate` after P&L is closed. */
  finalizeYearEndClose(
    input: { throughDate: string; reason: string; retainedEarningsAccount?: string; closingProposalId?: number; netIncomeCents?: bigint },
    by: string,
  ): { snapshotId: string; closedThrough: string | null; netIncomeCents: string; retainedEarningsCents: string } {
    return this.store.tx(() => finalizeYearEndClose(this.closeHost(), input, by));
  }

  /** CPA prior-period and close exception report. */
  closeExceptions(): CloseExceptionReport {
    return booksCloseExceptions(this.closeHost());
  }

  /** Import CPA-approved sovereign.accounting.aje.v1 payloads as tagged proposals. */
  importAjeV1(payload: unknown, by: string, fallbackSource: string): Proposal[] {
    return this.store.tx(() => importAjeV1(this.closeHost(), payload, by, fallbackSource));
  }

  /** PII-redacted packet or exception JSON for BYOK model context. */
  redactForModel(value: Json, scope: PacketRedactScope = {}): Json {
    return redactForModel(value, scope);
  }

  private closeHost(): CloseHost {
    return {
      store: this.store,
      dir: this.dir,
      clock: this.clock,
      guardrails: this.closeGuardrails,
      actor: (handle) => this.actorRow(handle),
      record: (id, type, ref, payload) => { this.record(id, type, ref, payload); },
      propose: (draft, by) => this.propose(draft, by),
      addSource: (input, by) => this.addSource(input, by),
      source: (displayNo) => this.source(displayNo),
      sourceBySha256: (hex) => this.sourceBySha256(hex),
      accounts: () => this.accounts(),
      closePeriod: (input, by) => this.closePeriod(input, by),
    };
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
    return readBooksStatus(this.store, this.name, this.head());
  }

  // ---- internals ----------------------------------------------------------------------------

  private record(actorId: number, type: EventType, ref: string, payload: Json): void {
    this.store.tx(() => {
      const ts = v.isoTimestamp(this.clock());
      const { seq } = appendEvent(this.store, { ts, actorId, type, ref, payload });
      applyEvent(this.store, { seq, ts, type, payload });
    });
  }

  private verifiedSubject(subject: string, expectedHash: string): ReturnType<typeof subjectContent> {
    const sub = subjectContent(this.store, subject);
    if (toHex(sub.contentHash) !== expectedHash) {
      fail('CONFLICT', `${sub.ref} has changed since you looked at it (expected hash ${toHex(sub.contentHash)}); read it again before signing`);
    }
    return sub;
  }

  private actorRow(handle: string): Actor {
    return readActorByHandle(this.store, handle);
  }

}

function defaultClock(): string {
  return new Date().toISOString();
}

function busy(options: BooksOptions): { busyTimeoutMs?: number } {
  return options.busyTimeoutMs === undefined ? {} : { busyTimeoutMs: options.busyTimeoutMs };
}

function proposeFlags(draft: EntryDraft): ProposeCloseFlags {
  return {
    ...(draft.autoReverse === undefined ? {} : { autoReverse: draft.autoReverse }),
    ...(draft.reverseDate === undefined ? {} : { reverseDate: draft.reverseDate }),
    ...(draft.confirmBackdate === undefined ? {} : { confirmBackdate: draft.confirmBackdate }),
    ...(draft.missingSupport === undefined ? {} : { missingSupport: draft.missingSupport }),
    ...(draft.audit === undefined ? {} : { audit: draft.audit }),
  };
}
