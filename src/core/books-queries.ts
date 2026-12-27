/**
 * Read-only query and row-mapping helpers for Books (actors, accounts, sources,
 * extractions, proposals, and reversal draft construction).
 */
import type { Account, Actor, EntryDraft, Extraction, Proposal, Signoff, SourceDoc } from './books-types.ts';
import type { Json } from './canonical.ts';
import { fail } from './errors.ts';
import type { AccountClass, ActorKind, EntryContent, NormalSide, Provenance, SignRole } from './events.ts';
import { toHex } from './hash.ts';
import { currentAccountNameSql } from './reports.ts';
import { bytesOrNull, num, numOrNull, str, type Row, type Store } from './store.ts';

/** Looks up an actor by handle, throwing NOT_FOUND if unregistered. */
export function readActorByHandle(store: Store, handle: string): Actor {
  const r = store.get('SELECT id, handle, kind, display_name, pubkey FROM actors WHERE handle = ?', handle);
  if (!r) fail('NOT_FOUND', `no actor "${handle}"; add one with: sa actor add`);
  return {
    id: num(r.id), handle: str(r.handle), kind: str(r.kind) as ActorKind,
    displayName: str(r.display_name), hasKey: r.pubkey !== null,
  };
}

/** Lists all actors ordered by id. */
export function listActors(store: Store): Actor[] {
  return store.all('SELECT id, handle, kind, display_name, pubkey FROM actors ORDER BY id').map((r) => ({
    id: num(r.id), handle: str(r.handle), kind: str(r.kind) as ActorKind,
    displayName: str(r.display_name), hasKey: r.pubkey !== null,
  }));
}

/** Lists all accounts ordered by account number. */
export function listAccounts(store: Store): Account[] {
  const nameSql = currentAccountNameSql('a');
  return store.all(`SELECT a.id, a.number, ${nameSql} AS name, a.class, a.normal FROM accounts a ORDER BY a.number`).map((r) => ({
    id: num(r.id), number: str(r.number), name: str(r.name),
    class: str(r.class) as AccountClass, normal: str(r.normal) as NormalSide,
  }));
}

/** True when the account has at least one posted ledger line. */
export function accountHasPostings(store: Store, accountNumber: string): boolean {
  return store.get(
    'SELECT 1 AS n FROM lines l JOIN accounts a ON a.id = l.account_id WHERE a.number = ? LIMIT 1',
    accountNumber,
  ) !== undefined;
}

/** Latest configured entity type from books.configured journal events, or null. */
export function readConfiguredEntityType(store: Store): string | null {
  const row = store.get("SELECT payload FROM journal WHERE type = 'books.configured' ORDER BY seq DESC LIMIT 1");
  if (row === undefined) return null;
  const parsed = JSON.parse(str(row.payload)) as { entityType?: unknown };
  return typeof parsed.entityType === 'string' && parsed.entityType.trim() !== '' ? parsed.entityType.trim() : null;
}

/** Source document with this sha-256 hex, or null. */
export function readSourceBySha256(store: Store, hex: string): SourceDoc | null {
  if (!/^[0-9a-f]{64}$/.test(hex)) fail('INVALID_INPUT', 'sha256 must be 64 lowercase hex characters');
  const r = store.get('SELECT display_no FROM source_docs WHERE sha256 = ?', Buffer.from(hex, 'hex'));
  return r ? readSource(store, str(r.display_no)) : null;
}

/** Reads one source document by display number (e.g. S-0001). */
export function readSource(store: Store, displayNo: string): SourceDoc {
  const r = store.get(
    'SELECT s.*, a.handle FROM source_docs s JOIN actors a ON a.id = s.received_by WHERE s.display_no = ?',
    displayNo,
  );
  if (!r) fail('NOT_FOUND', `no source ${displayNo}`);
  return mapSourceRow(r);
}

/** Maps a SQLite source_docs join row to SourceDoc. */
export function mapSourceRow(r: Row): SourceDoc {
  return {
    id: num(r.id), displayNo: str(r.display_no), sha256: toHex(bytesOrNull(r.sha256) ?? Buffer.alloc(0)),
    bytes: num(r.bytes), mediaType: str(r.media_type), originalName: str(r.original_name),
    storedPath: str(r.stored_path), provenance: str(r.provenance) as Provenance,
    receivedAt: str(r.received_at), receivedBy: str(r.handle),
  };
}

/** Reads one extraction record by id. */
export function readExtractionRow(store: Store, id: number): Extraction {
  const r = store.get(
    `SELECT x.*, s.display_no, a.handle, j.ts FROM extractions x JOIN source_docs s ON s.id = x.source_doc_id
       JOIN actors a ON a.id = x.recorded_by JOIN journal j ON j.seq = x.journal_seq WHERE x.id = ?`,
    id,
  );
  if (!r) fail('NOT_FOUND', `no extraction ${String(id)}`);
  const first = numOrNull(r.first_proposal_id);
  const last = numOrNull(r.last_proposal_id);
  return {
    id: num(r.id), source: str(r.display_no), extractor: str(r.extractor), profile: str(r.profile),
    rowCount: num(r.row_count), proposals: first === null || last === null ? null : { first, last },
    checks: JSON.parse(str(r.checks)) as Json, recordedBy: str(r.handle), recordedAt: str(r.ts),
    extractionVer: num(r.extraction_ver), hashAlg: str(r.hash_alg),
    sourceHash: toHex(bytesOrNull(r.source_hash) ?? Buffer.alloc(0)),
  };
}

/** Reads one proposal by id. */
export function readProposal(store: Store, id: number): Proposal {
  const r = store.get(
    `SELECT p.*, a.handle, e.number AS entry_number FROM proposals p JOIN actors a ON a.id = p.proposed_by
     LEFT JOIN entries e ON e.proposal_id = p.id WHERE p.id = ?`,
    id,
  );
  if (!r) fail('NOT_FOUND', `no proposal:${String(id)}`);
  return {
    id: num(r.id), entry: JSON.parse(str(r.payload)) as EntryContent,
    contentHash: toHex(bytesOrNull(r.payload_sha) ?? Buffer.alloc(0)),
    proposedBy: str(r.handle), postedAs: numOrNull(r.entry_number),
  };
}

/** Builds a reversing EntryDraft that negates every line of a posted journal entry. */
function mapReversalLine(l: EntryContent['lines'][number]): EntryDraft['lines'][number] {
  return { account: l.account, amountCents: -BigInt(l.amountCents), ...(l.memo === null ? {} : { memo: l.memo }) };
}

function mapReversalCite(c: EntryContent['cites'][number]): EntryDraft['cites'][number] {
  return {
    source: c.source,
    ...(c.page === null ? {} : { page: c.page }),
    ...(c.line === null ? {} : { line: c.line }),
    ...(c.quote === null ? {} : { quote: c.quote }),
  };
}

/** Builds a reversing EntryDraft that negates every line of a posted journal entry. */
export function buildReversalDraft(store: Store, entryNumber: number, input: { date: string; memo?: string }): EntryDraft {
  const r = store.get(
    'SELECT p.payload FROM entries e JOIN proposals p ON p.id = e.proposal_id WHERE e.number = ?',
    entryNumber,
  );
  if (!r) fail('NOT_FOUND', `no posted entry je:${String(entryNumber)}`);
  const original = JSON.parse(str(r.payload)) as EntryContent;
  return {
    date: input.date,
    memo: input.memo ?? `Reverses je:${String(entryNumber)}: ${original.memo}`,
    kind: 'reversing',
    reversesEntry: entryNumber,
    lines: original.lines.map(mapReversalLine),
    cites: original.cites.map(mapReversalCite),
  };
}

/** Lists sign-offs on a subject with currency flags. */
export function listSignoffs(
  store: Store,
  subject: string,
  currentHash: string,
): (Signoff & { current: boolean; statement: string; signedAt: string })[] {
  return store
    .all('SELECT s.*, a.handle FROM signoffs s JOIN actors a ON a.id = s.actor_id WHERE s.subject_ref = ? ORDER BY s.id', subject)
    .map((r) => {
      const contentHash = toHex(bytesOrNull(r.content_hash) ?? Buffer.alloc(0));
      return {
        id: num(r.id), subject, role: str(r.role) as SignRole, signer: str(r.handle), contentHash,
        headHash: toHex(bytesOrNull(r.head_hash) ?? Buffer.alloc(0)), signed: r.signature !== null,
        current: contentHash === currentHash, statement: str(r.statement), signedAt: str(r.signed_at),
      };
    });
}

/** True when a recode journal event replaced this proposal. */
export function proposalIsSuperseded(store: Store, proposalId: number): boolean {
  const row = store.get(
    `SELECT seq FROM journal WHERE type = 'proposal.superseded' AND json_extract(payload, '$.proposalId') = ? LIMIT 1`,
    proposalId,
  );
  return row !== undefined;
}

/** Proposal ids for the open, posted, or all filter; open skips recoded originals. */
export function listProposalIds(store: Store, filter: 'open' | 'posted' | 'all'): number[] {
  const where = { open: 'WHERE e.id IS NULL', posted: 'WHERE e.id IS NOT NULL', all: '' }[filter];
  const ids = store
    .all(`SELECT p.id FROM proposals p LEFT JOIN entries e ON e.proposal_id = p.id ${where} ORDER BY p.id`)
    .map((r) => num(r.id));
  return filter === 'open' ? ids.filter((id) => !proposalIsSuperseded(store, id)) : ids;
}

/** Refuses posting a proposal that is already posted or was recoded. */
export function assertProposalReadyToPost(prop: Proposal, superseded: boolean): void {
  if (prop.postedAs !== null) fail('DUPLICATE', `proposal:${prop.id} was already posted as je:${prop.postedAs}`);
  if (superseded) fail('NOT_ALLOWED', `proposal:${prop.id} was recoded; post the replacement instead`);
}

/** Refuses recoding a proposal that is already posted or already replaced. */
export function assertProposalReadyToSupersede(prop: Proposal, superseded: boolean): void {
  if (prop.postedAs !== null) fail('NOT_ALLOWED', `proposal:${prop.id} is already posted`);
  if (superseded) fail('DUPLICATE', `proposal:${prop.id} was already recoded`);
}

/** Summarizes counts and chain head for Books.status(). */
export function readBooksStatus(store: Store, name: string, head: { seq: number; hash: string }): {
  name: string; head: { seq: number; hash: string }; actors: number; accounts: number; sources: number; openProposals: number; entries: number;
} {
  const count = (sql: string): number => num(store.get(sql)?.n);
  return {
    name,
    head,
    actors: count('SELECT count(*) AS n FROM actors'),
    accounts: count('SELECT count(*) AS n FROM accounts'),
    sources: count('SELECT count(*) AS n FROM source_docs'),
    openProposals: count(`SELECT count(*) AS n FROM proposals p LEFT JOIN entries e ON e.proposal_id = p.id
      WHERE e.id IS NULL AND p.id NOT IN (
        SELECT CAST(json_extract(payload, '$.proposalId') AS INTEGER) FROM journal WHERE type = 'proposal.superseded'
      )`),
    entries: count('SELECT count(*) AS n FROM entries'),
  };
}

export { appendEvent, readHead } from './journal.ts';
export { formatSourceNo } from './refs.ts';
export { generalLedger, periodTrialBalance, trialBalance, type LedgerAccount, type LedgerQuery, type TrialBalance } from './reports.ts';
export { subjectContent } from './subjects.ts';
export type { Account, Actor, BooksOptions, EntryDraft, Extraction, PostedEntry, Proposal, Signoff, SourceDoc } from './books-types.ts';
