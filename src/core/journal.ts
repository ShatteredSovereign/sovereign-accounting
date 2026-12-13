/**
 * The hash-chained journal: one row per fact, each row's hash covering the previous row's hash.
 *
 * hash(n) = sha256( hash(n-1) || canonicalJSON({seq, ts, actor, type, ref, payload}) ), with 32
 * zero bytes standing in for hash(0). Changing, removing, inserting or reordering any row changes
 * every hash after it, so `verifyChain` finds the first row that no longer fits.
 *
 * What this does not do: stop someone who rewrites the whole file and recomputes every hash. The
 * defence for that is keeping a copy of a recent head hash somewhere else (an exported manifest, a
 * sign-off, an email) and checking it with `verify({ expectedHead })`.
 */
import { canonicalize, type Json } from './canonical.ts';
import { sha256 } from './hash.ts';
import { bytes, num, str, type Store } from './store.ts';

export const GENESIS: Buffer = Buffer.alloc(32);

export interface JournalEvent {
  readonly seq: number;
  readonly ts: string;
  readonly actorId: number;
  readonly type: string;
  readonly ref: string;
  readonly payload: Json;
}

export function eventHash(prevHash: Uint8Array, e: JournalEvent): Buffer {
  const body = canonicalize({ seq: e.seq, ts: e.ts, actor: e.actorId, type: e.type, ref: e.ref, payload: e.payload });
  return sha256(Buffer.concat([prevHash, Buffer.from(body, 'utf8')]));
}

export function readHead(store: Store): { seq: number; hash: Buffer } {
  const row = store.get('SELECT seq, hash FROM journal ORDER BY seq DESC LIMIT 1');
  return row ? { seq: num(row.seq), hash: bytes(row.hash) } : { seq: 0, hash: GENESIS };
}

/** Append one event. Must run inside Store.tx so the head read and the insert are atomic. */
export function appendEvent(store: Store, e: Omit<JournalEvent, 'seq'>): { seq: number; hash: Buffer; prevHash: Buffer } {
  const head = readHead(store);
  const event: JournalEvent = { ...e, seq: head.seq + 1 };
  const hash = eventHash(head.hash, event);
  store.run(
    'INSERT INTO journal(seq, prev_hash, hash, ts, actor_id, type, ref, payload) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    event.seq, head.hash, hash, event.ts, event.actorId, event.type, event.ref, canonicalize(event.payload),
  );
  return { seq: event.seq, hash, prevHash: head.hash };
}

export interface ChainRow {
  readonly event: JournalEvent;
  readonly payloadText: string;
  readonly prevHash: Buffer;
  readonly hash: Buffer;
}

export interface ChainProblem {
  readonly code: 'CHAIN_GAP' | 'CHAIN_LINK' | 'CHAIN_HASH' | 'PAYLOAD_NOT_CANONICAL' | 'PAYLOAD_NOT_JSON';
  readonly seq: number;
  readonly message: string;
}

/** Walk the journal in order, yielding each row with any chain problem found at that row. */
export function* walkChain(store: Store): Generator<{ row: ChainRow | null; problems: ChainProblem[] }> {
  let expectedSeq = 1;
  let prev = GENESIS;
  for (const r of store.stmt('SELECT seq, prev_hash, hash, ts, actor_id, type, ref, payload FROM journal ORDER BY seq').iterate()) {
    const problems: ChainProblem[] = [];
    const seq = num(r.seq);
    const payloadText = str(r.payload);
    if (seq !== expectedSeq) problems.push({ code: 'CHAIN_GAP', seq, message: `expected journal row ${expectedSeq}, found ${seq}` });
    const prevHash = bytes(r.prev_hash);
    const hash = bytes(r.hash);
    if (!prevHash.equals(prev)) problems.push({ code: 'CHAIN_LINK', seq, message: `row ${seq} does not point at the hash of the row before it` });
    let payload: Json;
    try {
      payload = JSON.parse(payloadText) as Json;
    } catch {
      problems.push({ code: 'PAYLOAD_NOT_JSON', seq, message: `row ${seq} payload is not valid JSON` });
      yield { row: null, problems };
      expectedSeq = seq + 1;
      prev = hash;
      continue;
    }
    if (canonicalSafe(payload) !== payloadText) {
      problems.push({ code: 'PAYLOAD_NOT_CANONICAL', seq, message: `row ${seq} payload is not in canonical form` });
    }
    const event: JournalEvent = { seq, ts: str(r.ts), actorId: num(r.actor_id), type: str(r.type), ref: str(r.ref), payload };
    if (!safeHashMatches(prevHash, event, hash)) {
      problems.push({ code: 'CHAIN_HASH', seq, message: `row ${seq} content does not match its hash (edited after it was written)` });
    }
    yield { row: { event, payloadText, prevHash, hash }, problems };
    expectedSeq = seq + 1;
    prev = hash;
  }
}

function safeHashMatches(prevHash: Buffer, event: JournalEvent, hash: Buffer): boolean {
  try {
    return eventHash(prevHash, event).equals(hash);
  } catch {
    return false; // a payload that cannot be canonicalized (e.g. a float was written in) cannot match
  }
}

function canonicalSafe(v: Json): string | null {
  try {
    return canonicalize(v);
  } catch {
    return null;
  }
}
