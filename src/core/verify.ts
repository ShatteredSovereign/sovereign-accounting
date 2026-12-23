/**
 * verify(): everything that can be checked about a books file, in one pass, reported as data.
 *
 * 1. The journal chain: every row in order, linked to the one before, hashing to its stored hash.
 * 2. Replay: the journal is applied to an empty scratch database with the same code that wrote the
 *    live tables, and every domain table is compared row by row. Any row edited, deleted or added
 *    behind the journal's back is a difference.
 * 3. Rules: each entry balances and was posted by a human under an approver sign-off whose content
 *    hash matches the proposal; each sign-off still matches its subject (or is reported stale), sits
 *    on the chain head it claims, and carries a valid signature when the signer has a key; the
 *    trial balance nets to zero; foreign keys hold; stored source files still match their hashes.
 * 4. Optionally, that a head hash recorded somewhere else still appears in the chain.
 */
import { fail } from './errors.ts';
import { applyEvent } from './events.ts';
import { EXTRACTION_FORMAT, KNOWN_HASH_ALGS, KNOWN_SIG_ALGS, SIG_NONE, SIGNOFF_FORMAT } from './algorithms.ts';
import { fromHex, sha256, toHex } from './hash.ts';
import { readHead, walkChain } from './journal.ts';
import { DOMAIN_TABLES, PRIMARY_KEYS, type DomainTable } from './schema.ts';
import { verifySignoff } from './signing.ts';
import { sourceFileStatus, unreferencedSourceFiles } from './source-docs.ts';
import { subjectContent } from './subjects.ts';
import { big, bytes, bytesOrNull, num, str, Store, type Row } from './store.ts';
import { canonicalize, type Json } from './canonical.ts';

/** One problem or warning found by verify: a stable code, an optional reference to the thing involved, and a message for people. */
export interface Problem {
  readonly code: string;
  readonly ref?: string;
  readonly message: string;
}

/** The result of verify. ok is true when problems is empty; head is the current chain head hash and journalRows the number of journal rows checked. Warnings do not make ok false. */
export interface VerifyReport {
  readonly ok: boolean;
  readonly head: string;
  readonly journalRows: number;
  readonly problems: readonly Problem[];
  readonly warnings: readonly Problem[];
}

export interface VerifyOptions {
  /** A head hash (hex) recorded outside the books. Verify fails if it is not in the chain. */
  readonly expectedHead?: string;
  /** Folder that holds sources/. Without it, stored files are not re-hashed. */
  readonly booksDir?: string | null;
}

const MAX_PROBLEMS = 500;

class Findings {
  readonly problems: Problem[] = [];
  readonly warnings: Problem[] = [];
  private dropped = 0;
  add(p: Problem): void {
    if (this.problems.length < MAX_PROBLEMS) this.problems.push(p);
    else this.dropped++;
  }
  warn(p: Problem): void {
    if (this.warnings.length < MAX_PROBLEMS) this.warnings.push(p);
  }
  finish(): void {
    if (this.dropped > 0) this.problems.push({ code: 'TRUNCATED', message: `${this.dropped} more problems not listed` });
  }
}

export function verifyBooks(store: Store, options: VerifyOptions = {}): VerifyReport {
  const f = new Findings();
  const journalRows = replayAndCompare(store, f);
  checkProposals(store, f);
  checkEntries(store, f);
  checkSignoffs(store, f);
  checkExtractions(store, f);
  checkTotals(store, f);
  for (const r of store.all('PRAGMA foreign_key_check')) {
    f.add({ code: 'FK_VIOLATION', message: `${String(r.table)} row ${String(r.rowid)} points at a missing ${String(r.parent)} row` });
  }
  if (options.booksDir !== undefined && options.booksDir !== null) checkSourceFiles(store, options.booksDir, f);
  if (options.expectedHead !== undefined) checkExpectedHead(store, options.expectedHead, f);
  f.finish();
  return { ok: f.problems.length === 0, head: toHex(readHead(store).hash), journalRows, problems: f.problems, warnings: f.warnings };
}

function replayAndCompare(store: Store, f: Findings): number {
  const scratch = new Store(':memory:');
  let rows = 0;
  try {
    for (const { row, problems } of walkChain(store)) {
      rows++;
      for (const p of problems) f.add({ code: p.code, ref: `journal:${p.seq}`, message: p.message });
      if (row) replayOne(scratch, row.event.seq, row.hash, row.event, row.payloadText, f);
    }
    for (const table of DOMAIN_TABLES) compareTable(store, scratch, table, f);
    compareSchema(store, scratch, f);
  } finally {
    scratch.close();
  }
  return rows;
}

/**
 * The live database must have exactly the tables, indexes, triggers and columns that this code
 * creates. The scratch store is built by the same code, so any difference is an added, dropped or
 * altered schema object: a removed append-only trigger, a new trigger that rewrites rows, an extra
 * column. The rows would still be compared, but the schema decides what future writes do.
 */
function compareSchema(live: Store, scratch: Store, f: Findings): void {
  const sql = "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY type, name";
  const describe = (s: Store): Map<string, string> => new Map(s.all(sql).map((r) => [`${str(r.type)} ${str(r.name)}`, `${str(r.tbl_name)}|${r.sql === null ? '' : str(r.sql)}`]));
  const a = describe(live);
  const b = describe(scratch);
  for (const [key, text] of a) {
    if (!b.has(key)) f.add({ code: 'SCHEMA_CHANGED', ref: key, message: `${key} exists in the file but is not part of this schema` });
    else if (b.get(key) !== text) f.add({ code: 'SCHEMA_CHANGED', ref: key, message: `${key} was altered; it differs from what this version creates` });
  }
  for (const key of b.keys()) {
    if (!a.has(key)) f.add({ code: 'SCHEMA_CHANGED', ref: key, message: `${key} is missing from the file (dropped?)` });
  }
}

function replayOne(scratch: Store, seq: number, hash: Buffer, e: { ts: string; actorId: number; type: string; ref: string; payload: Json; chainVer: number; hashAlg: string }, payloadText: string, f: Findings): void {
  scratch.db.exec('SAVEPOINT ev');
  try {
    const prev = readHead(scratch);
    scratch.run(
      'INSERT INTO journal(seq, prev_hash, hash, ts, actor_id, type, ref, payload, chain_ver, hash_alg) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      prev.seq + 1, prev.hash, hash, e.ts, e.actorId, e.type, e.ref, payloadText, e.chainVer, e.hashAlg,
    );
    applyEvent(scratch, prev.seq + 1, e.ts, e.type, e.payload);
    scratch.db.exec('RELEASE ev');
  } catch (err) {
    scratch.db.exec('ROLLBACK TO ev');
    scratch.db.exec('RELEASE ev');
    f.add({ code: 'REPLAY_FAILED', ref: `journal:${seq}`, message: `journal row ${seq} (${e.type}) cannot be replayed: ${(err as Error).message}` });
  }
}

function rowKey(row: Row, keys: readonly string[]): (bigint | string)[] {
  return keys.map((k) => {
    const v = row[k];
    return typeof v === 'bigint' ? v : String(v);
  });
}

function compareKeys(a: (bigint | string)[], b: (bigint | string)[]): number {
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x === undefined || y === undefined || x === y) continue;
    return x < y ? -1 : 1;
  }
  return 0;
}

function rowText(row: Row): string {
  const out: Record<string, Json> = {};
  for (const [k, v] of Object.entries(row)) {
    out[k] = v instanceof Uint8Array ? toHex(v) : typeof v === 'bigint' ? v.toString() : v;
  }
  return canonicalize(out);
}

function compareTable(live: Store, scratch: Store, table: DomainTable, f: Findings): void {
  const keys = PRIMARY_KEYS[table];
  const sql = `SELECT * FROM ${table} ORDER BY ${keys.join(', ')}`;
  const a = live.db.prepare(sql);
  const b = scratch.db.prepare(sql);
  a.setReadBigInts(true);
  b.setReadBigInts(true);
  const ia = a.iterate();
  const ib = b.iterate();
  let ra = ia.next();
  let rb = ib.next();
  const label = (r: Row): string => `${table}(${rowKey(r, keys).join(', ')})`;
  while (!ra.done || !rb.done) {
    const c = ra.done ? 1 : rb.done ? -1 : compareKeys(rowKey(ra.value, keys), rowKey(rb.value, keys));
    if (c < 0 && !ra.done) {
      f.add({ code: 'ROW_NOT_IN_JOURNAL', ref: label(ra.value), message: `${label(ra.value)} exists but no journal event created it` });
      ra = ia.next();
    } else if (c > 0 && !rb.done) {
      f.add({ code: 'ROW_MISSING', ref: label(rb.value), message: `${label(rb.value)} is in the journal but missing from the table (deleted?)` });
      rb = ib.next();
    } else if (!ra.done && !rb.done) {
      if (rowText(ra.value) !== rowText(rb.value)) {
        f.add({ code: 'ROW_CHANGED', ref: label(ra.value), message: `${label(ra.value)} differs from what its journal event recorded (edited?)` });
      }
      ra = ia.next();
      rb = ib.next();
    }
  }
}

function checkProposals(store: Store, f: Findings): void {
  for (const r of store.stmt('SELECT id, payload, payload_sha FROM proposals ORDER BY id').iterate()) {
    if (!sha256(str(r.payload)).equals(bytes(r.payload_sha))) {
      f.add({ code: 'PROPOSAL_HASH', ref: `proposal:${num(r.id)}`, message: `proposal ${num(r.id)} content does not match its stored hash` });
    }
  }
}

function checkEntries(store: Store, f: Findings): void {
  const sums = new Map<number, { net: bigint; debit: bigint; lines: number }>();
  for (const r of store.stmt('SELECT entry_id, amount_cents FROM lines').iterate()) {
    const id = num(r.entry_id);
    const s = sums.get(id) ?? { net: 0n, debit: 0n, lines: 0 };
    const amt = big(r.amount_cents);
    s.net += amt;
    if (amt > 0n) s.debit += amt;
    s.lines++;
    sums.set(id, s);
  }
  const sql = `SELECT e.id, e.number, e.debit_cents, e.proposal_id, s.subject_ref, s.role, s.content_hash, p.payload_sha,
                      sa.kind AS signer_kind, pa.kind AS poster_kind
               FROM entries e LEFT JOIN signoffs s ON s.id = e.signoff_id LEFT JOIN proposals p ON p.id = e.proposal_id
               LEFT JOIN actors sa ON sa.id = s.actor_id LEFT JOIN actors pa ON pa.id = e.posted_by ORDER BY e.id`;
  for (const r of store.stmt(sql).iterate()) {
    const ref = `je:${num(r.number)}`;
    const s = sums.get(num(r.id));
    if (!s || s.lines < 2) f.add({ code: 'ENTRY_LINES', ref, message: `${ref} has fewer than two lines` });
    else if (s.net !== 0n || s.debit !== big(r.debit_cents)) f.add({ code: 'ENTRY_UNBALANCED', ref, message: `${ref} does not balance` });
    if (!approvedBy(r)) {
      f.add({ code: 'ENTRY_NOT_APPROVED', ref, message: `${ref} is not backed by a matching human approver sign-off` });
    }
    if (r.poster_kind !== 'human') f.add({ code: 'ENTRY_NOT_HUMAN', ref, message: `${ref} was not posted by a human` });
  }
}

/** True when the entry's sign-off is a human approver's, on this proposal, over its exact content. */
function approvedBy(r: Row): boolean {
  const hashOk = r.content_hash instanceof Uint8Array && r.payload_sha instanceof Uint8Array && Buffer.from(r.content_hash).equals(r.payload_sha);
  return hashOk && r.subject_ref === `proposal:${num(r.proposal_id)}` && r.role === 'approver' && r.signer_kind === 'human';
}

/**
 * Algorithm identifiers on a sign-off. An identifier this version does not know, or one that
 * contradicts the row (says signed but has no signature, or the reverse), is refused outright.
 */
function checkSignoffAlgorithms(r: Row, ref: string, sig: Uint8Array | null, f: Findings): void {
  const ver = Number(r.signoff_ver);
  const known = ver === SIGNOFF_FORMAT && typeof r.hash_alg === 'string' && KNOWN_HASH_ALGS.has(r.hash_alg) && typeof r.sig_alg === 'string' && KNOWN_SIG_ALGS.has(r.sig_alg);
  if (!known) {
    f.add({ code: 'SIGNOFF_ALG_UNKNOWN', ref, message: ref + ' names sign-off format ' + String(r.signoff_ver) + ', hash ' + String(r.hash_alg) + ', signature ' + String(r.sig_alg) + ', which this version does not know' });
  } else if ((sig === null) !== (r.sig_alg === SIG_NONE)) {
    f.add({ code: 'SIGNOFF_ALG_MISMATCH', ref, message: ref + ' says signature algorithm ' + String(r.sig_alg) + ' but ' + (sig === null ? 'has no signature' : 'has one') });
  }
}

function checkSignoffs(store: Store, f: Findings): void {
  const sql = `SELECT s.id, s.subject_ref, s.content_hash, s.head_hash, s.signature, s.signoff_ver, s.hash_alg, s.sig_alg, a.kind, a.pubkey, j.prev_hash
               FROM signoffs s LEFT JOIN actors a ON a.id = s.actor_id LEFT JOIN journal j ON j.seq = s.journal_seq ORDER BY s.id`;
  for (const r of store.all(sql)) {
    const ref = `sig:${num(r.id)}`;
    const contentHash = bytes(r.content_hash);
    const headHash = bytes(r.head_hash);
    if (r.kind !== 'human') f.add({ code: 'SIGNOFF_NOT_HUMAN', ref, message: `${ref} was not made by a human` });
    if (!(r.prev_hash instanceof Uint8Array) || !headHash.equals(r.prev_hash)) {
      f.add({ code: 'SIGNOFF_HEAD', ref, message: `${ref} claims a chain head that is not where it sits in the journal` });
    }
    checkSubject(store, ref, str(r.subject_ref), contentHash, f);
    const pub = bytesOrNull(r.pubkey);
    const sig = bytesOrNull(r.signature);
    const ids = { signoffVer: Number(r.signoff_ver), hashAlg: typeof r.hash_alg === 'string' ? r.hash_alg : '', sigAlg: typeof r.sig_alg === 'string' ? r.sig_alg : '' };
    checkSignoffAlgorithms(r, ref, sig, f);
    if (pub !== null && sig === null) f.add({ code: 'SIGNATURE_MISSING', ref, message: `${ref} is unsigned but its signer has a registered key` });
    if (sig !== null && (pub === null || !verifySignoff(pub, ids, contentHash, headHash, sig))) {
      f.add({ code: 'SIGNATURE_INVALID', ref, message: `${ref} has a signature that does not verify` });
    }
  }
}

function checkSubject(store: Store, ref: string, subject: string, contentHash: Buffer, f: Findings): void {
  let current: Buffer;
  let kind: string;
  try {
    const s = subjectContent(store, subject);
    current = s.contentHash;
    kind = s.kind;
  } catch (err) {
    f.add({ code: 'SIGNOFF_SUBJECT', ref, message: `${ref} signs ${subject}, which cannot be read: ${(err as Error).message}` });
    return;
  }
  if (current.equals(contentHash)) return;
  if (kind === 'tb') f.warn({ code: 'SIGNOFF_STALE', ref, message: `${ref} approved ${subject}, but those numbers have changed since (a back-dated entry?)` });
  else f.add({ code: 'SIGNOFF_INVALID', ref, message: `${ref} no longer matches the content of ${subject}` });
}

/**
 * Extraction records (P1): the format version and hash algorithm must be ones this version knows,
 * and the recorded source hash must be the hash of the source document it names, so an extraction
 * can never be moved onto different bytes.
 */
function checkExtractions(store: Store, f: Findings): void {
  const sql = 'SELECT x.id, x.extraction_ver, x.hash_alg, x.source_hash, s.sha256 FROM extractions x LEFT JOIN source_docs s ON s.id = x.source_doc_id ORDER BY x.id';
  for (const r of store.all(sql)) {
    const ref = 'extraction:' + String(num(r.id));
    const known = Number(r.extraction_ver) === EXTRACTION_FORMAT && typeof r.hash_alg === 'string' && KNOWN_HASH_ALGS.has(r.hash_alg);
    if (!known) {
      f.add({ code: 'EXTRACTION_ALG_UNKNOWN', ref, message: ref + ' names extraction format ' + String(r.extraction_ver) + ' with hash ' + String(r.hash_alg) + ', which this version does not know' });
    }
    const recorded = bytesOrNull(r.source_hash);
    const actual = bytesOrNull(r.sha256);
    if (recorded === null || actual === null || !recorded.equals(actual)) {
      f.add({ code: 'EXTRACTION_SOURCE', ref, message: ref + ' does not match the hash of the source document it names' });
    }
  }
}

function checkTotals(store: Store, f: Findings): void {
  let total = 0n;
  for (const r of store.stmt('SELECT amount_cents FROM lines').iterate()) total += big(r.amount_cents);
  if (total !== 0n) f.add({ code: 'TB_NOT_ZERO', message: `all lines together sum to ${total} cents instead of zero` });
}

function checkSourceFiles(store: Store, booksDir: string, f: Findings): void {
  const known = new Set<string>();
  for (const r of store.stmt('SELECT display_no, stored_path, sha256 FROM source_docs ORDER BY id').iterate()) {
    known.add(str(r.stored_path));
    const ref = `src:${str(r.display_no)}`;
    let status: string;
    try {
      status = sourceFileStatus(booksDir, str(r.stored_path), bytes(r.sha256));
    } catch (err) {
      f.add({ code: 'SOURCE_PATH', ref, message: `${ref}: ${(err as Error).message}` });
      continue;
    }
    if (status === 'missing') f.add({ code: 'SOURCE_MISSING', ref, message: `${ref} file is missing from sources/` });
    if (status === 'changed') f.add({ code: 'SOURCE_CHANGED', ref, message: `${ref} file no longer matches the hash recorded when it was received` });
  }
  for (const stray of unreferencedSourceFiles(booksDir, known)) {
    f.warn({ code: 'SOURCE_UNREFERENCED', ref: stray, message: `${stray} is in the evidence folder but no source document refers to it` });
  }
}

function checkExpectedHead(store: Store, expected: string, f: Findings): void {
  let hash: Buffer;
  try {
    hash = fromHex(expected.toLowerCase(), 32, 'expected head');
  } catch (err) {
    fail('INVALID_INPUT', (err as Error).message);
  }
  if (!store.get('SELECT seq FROM journal WHERE hash = ?', hash)) {
    f.add({ code: 'HEAD_NOT_FOUND', message: 'the head hash recorded elsewhere is not in this journal; history before it was rewritten' });
  }
}
