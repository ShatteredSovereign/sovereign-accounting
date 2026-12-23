/**
 * Journal event payloads and the one function that turns an event into domain rows.
 *
 * `applyEvent` is used twice: when a fact is first recorded, and again by `verify`, which replays
 * the whole journal into a scratch database and compares the result with the live tables. Because
 * both paths share this code, any domain row that was edited, deleted or added without a matching
 * journal event shows up as a difference.
 */
import { canonicalize, type Json } from './canonical.ts';
import { fail } from './errors.ts';
import { fromHex, sha256 } from './hash.ts';
import { num, str, type Store } from './store.ts';

/** Who an actor is: a human may sign and post; an agent or code may propose but never sign or post. */
export type ActorKind = 'human' | 'agent' | 'code';
/** Account class: A asset, L liability, E equity, R revenue, X expense. */
export type AccountClass = 'A' | 'L' | 'E' | 'R' | 'X';
/** The side of an account that increases its balance: D debit or C credit. */
export type NormalSide = 'D' | 'C';
/** The kind of journal entry: an ordinary book entry, an adjusting entry, a reversing entry that undoes an earlier one, or an opening balance entry. */
export type EntryKind = 'book' | 'adjusting' | 'reversing' | 'opening';
/** Where a source document came from: the client, the firm, a third_party, or agent_derived (produced by an agent from other material). */
export type Provenance = 'client' | 'firm' | 'third_party' | 'agent_derived';
/** The role a person signs in: preparer, reviewer or approver. Posting needs an approver sign-off. */
export type SignRole = 'preparer' | 'reviewer' | 'approver';

export type ActorPayload = { id: number; handle: string; kind: ActorKind; displayName: string; pubkey: string | null };
export type BooksCreatedPayload = { name: string; schema: number; system: ActorPayload };
export type AccountPayload = { id: number; number: string; name: string; class: AccountClass; normal: NormalSide };
export type SourcePayload = {
  id: number; displayNo: string; sha256: string; bytes: number; mediaType: string;
  originalName: string; storedPath: string; provenance: Provenance; receivedBy: number;
};
/** The exact content a person signs when they approve a proposed entry. */
export type EntryContent = {
  date: string; kind: EntryKind; memo: string; reversesEntry: number | null;
  lines: { n: number; account: string; amountCents: string; memo: string | null }[];
  cites: { n: number; source: string; page: number | null; line: number | null; quote: string | null; quoteChecked: boolean }[];
};
export type ProposalPayload = { id: number; kind: 'entry'; entry: EntryContent; proposedBy: number };
export type SignoffPayload = {
  id: number; subjectRef: string; contentHash: string; role: SignRole; actorId: number;
  statement: string; headHash: string; signature: string | null;
  signoffVer: number; hashAlg: string; sigAlg: string;
};
export type PostedPayload = { id: number; number: number; proposalId: number; signoffId: number; postedBy: number };
/** What an extractor read from a source document (P1). checks is the extractor's own report. */
export type ExtractionPayload = {
  id: number; sourceDocId: number; extractor: string; profile: string; rowCount: number;
  firstProposalId: number | null; lastProposalId: number | null; checks: Json; recordedBy: number;
  /** Format version, the algorithm of sourceHash, and the hash of the exact source bytes read. */
  extractionVer: number; hashAlg: string; sourceHash: string;
};

export type EventType =
  | 'books.created' | 'actor.added' | 'account.added' | 'source.received'
  | 'proposal.created' | 'signoff.added' | 'entry.posted' | 'extraction.recorded';

type Applier = (store: Store, seq: number, ts: string, payload: never) => void;

const APPLIERS: Record<EventType, Applier> = {
  'books.created': (store, seq, _ts, p: BooksCreatedPayload) => {
    insertActor(store, seq, p.system);
  },
  'actor.added': (store, seq, _ts, p: ActorPayload) => {
    insertActor(store, seq, p);
  },
  'account.added': (store, seq, _ts, p: AccountPayload) => {
    store.run('INSERT INTO accounts(id, number, name, class, normal, journal_seq) VALUES (?, ?, ?, ?, ?, ?)', p.id, p.number, p.name, p.class, p.normal, seq);
  },
  'source.received': (store, seq, ts, p: SourcePayload) => {
    store.run(
      `INSERT INTO source_docs(id, display_no, sha256, bytes, media_type, original_name, stored_path, provenance, received_at, received_by, journal_seq)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      p.id, p.displayNo, fromHex(p.sha256, 32, 'sha256'), p.bytes, p.mediaType, p.originalName, p.storedPath, p.provenance, ts, p.receivedBy, seq,
    );
  },
  'proposal.created': (store, seq, _ts, p: ProposalPayload) => {
    applyProposal(store, seq, p);
  },
  'signoff.added': (store, seq, ts, p: SignoffPayload) => {
    store.run(
      `INSERT INTO signoffs(id, subject_ref, content_hash, role, actor_id, statement, head_hash, signature, signed_at, signoff_ver, hash_alg, sig_alg, journal_seq)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      p.id, p.subjectRef, fromHex(p.contentHash, 32, 'contentHash'), p.role, p.actorId, p.statement,
      fromHex(p.headHash, 32, 'headHash'), p.signature === null ? null : fromHex(p.signature, 64, 'signature'), ts,
      p.signoffVer, p.hashAlg, p.sigAlg, seq,
    );
  },
  'entry.posted': (store, seq, _ts, p: PostedPayload) => {
    applyPosting(store, seq, p);
  },
  'extraction.recorded': (store, seq, _ts, p: ExtractionPayload) => {
    store.run(
      `INSERT INTO extractions(id, source_doc_id, extractor, profile, row_count, first_proposal_id, last_proposal_id, checks,
         extraction_ver, hash_alg, source_hash, recorded_by, journal_seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      p.id, p.sourceDocId, p.extractor, p.profile, p.rowCount, p.firstProposalId, p.lastProposalId, canonicalize(p.checks),
      p.extractionVer, p.hashAlg, fromHex(p.sourceHash, 32, 'sourceHash'), p.recordedBy, seq,
    );
  },
};

export function isEventType(t: string): t is EventType {
  return Object.hasOwn(APPLIERS, t);
}

export function applyEvent(store: Store, seq: number, ts: string, type: string, payload: Json): void {
  if (!isEventType(type)) fail('SCHEMA', `unknown journal event type: ${type}`);
  (APPLIERS[type] as (s: Store, q: number, t: string, p: Json) => void)(store, seq, ts, payload);
}

/** The canonical text of an entry proposal is stored as-is, so its hash can be recomputed exactly. */
function canonicalEntry(entry: EntryContent): string {
  return canonicalize(entry);
}

function insertActor(store: Store, seq: number, p: ActorPayload): void {
  store.run(
    'INSERT INTO actors(id, handle, kind, display_name, pubkey, journal_seq) VALUES (?, ?, ?, ?, ?, ?)',
    p.id, p.handle, p.kind, p.displayName, p.pubkey === null ? null : fromHex(p.pubkey, 32, 'pubkey'), seq,
  );
}

function applyProposal(store: Store, seq: number, p: ProposalPayload): void {
  const text = canonicalEntry(p.entry);
  store.run(
    'INSERT INTO proposals(id, kind, payload, payload_sha, proposed_by, journal_seq) VALUES (?, ?, ?, ?, ?, ?)',
    p.id, p.kind, text, sha256(text), p.proposedBy, seq,
  );
  for (const c of p.entry.cites) {
    const src = store.get('SELECT id FROM source_docs WHERE display_no = ?', c.source);
    if (!src) fail('NOT_FOUND', `cited source ${c.source} does not exist`);
    store.run(
      'INSERT INTO cites(owner_ref, n, source_doc_id, page, line, quote, quote_checked, journal_seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      `proposal:${p.id}`, c.n, src.id ?? null, c.page, c.line, c.quote, c.quoteChecked ? 1 : 0, seq,
    );
  }
}

/** An entry's rows are derived from the signed proposal, never from the posting event, so what was
 *  posted can only ever be exactly what was approved. */
function applyPosting(store: Store, seq: number, p: PostedPayload): void {
  const prop = store.get('SELECT payload FROM proposals WHERE id = ?', p.proposalId);
  if (!prop) fail('NOT_FOUND', `proposal ${p.proposalId} does not exist`);
  const entry = JSON.parse(str(prop.payload)) as EntryContent;
  let debit = 0n;
  const lines = entry.lines.map((l) => {
    const acct = store.get('SELECT id FROM accounts WHERE number = ?', l.account);
    if (!acct) fail('NOT_FOUND', `account ${l.account} does not exist`);
    const amount = BigInt(l.amountCents);
    if (amount > 0n) debit += amount;
    return { n: l.n, accountId: num(acct.id), amount, memo: l.memo };
  });
  let reversesId: number | null = null;
  if (entry.reversesEntry !== null) {
    const target = store.get('SELECT id FROM entries WHERE number = ?', entry.reversesEntry);
    if (!target) fail('NOT_FOUND', `entry ${entry.reversesEntry} does not exist`);
    reversesId = num(target.id);
  }
  store.run(
    `INSERT INTO entries(id, number, entry_date, kind, memo, debit_cents, credit_cents, reverses_entry_id, proposal_id, signoff_id, posted_by, journal_seq)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    p.id, p.number, entry.date, entry.kind, entry.memo, debit, debit, reversesId, p.proposalId, p.signoffId, p.postedBy, seq,
  );
  for (const l of lines) {
    store.run('INSERT INTO lines(entry_id, line_no, account_id, amount_cents, memo, journal_seq) VALUES (?, ?, ?, ?, ?, ?)', p.id, l.n, l.accountId, l.amount, l.memo, seq);
  }
}

export function nextId(store: Store, table: string): number {
  // table names here come from code, never from input
  const row = store.get(`SELECT COALESCE(max(id), 0) + 1 AS n FROM ${table}`);
  return num(row?.n);
}

