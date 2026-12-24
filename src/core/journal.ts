/**
 * The hash-chained journal: one row per fact, each row's hash covering the previous row's hash.
 *
 * hash(n) = sha256( hash(n-1) || canonicalJSON({v, alg, seq, ts, actor, type, ref, payload}) ), with 32
 * zero bytes standing in for hash(0). Changing, removing, inserting or reordering any row changes
 * every hash after it, so `verifyChain` finds the first row that no longer fits.
 *
 * What this does not do: stop someone who rewrites the whole file and recomputes every hash. The
 * defence for that is keeping a copy of a recent head hash somewhere else (an exported manifest, a
 * sign-off, an email) and checking it with `verify({ expectedHead })`.
 */
import { canonicalize, type Json } from './canonical.ts';
import { CHAIN_FORMAT, HASH_SHA256, KNOWN_HASH_ALGS } from './hash.ts';
import { sha256 } from './hash.ts';
import { bytes, num, str, type Row, type Store } from './store.ts';

export const GENESIS: Buffer = Buffer.alloc(32);

/** One immutable event row stored in the append-only journal hash chain. */
export interface JournalEvent {
  readonly seq: number;
  readonly ts: string;
  readonly actorId: number;
  readonly type: string;
  readonly ref: string;
  readonly payload: Json;
  /** Chain format version of this row. */
  readonly chainVer: number;
  /** Hash algorithm that produced this row's hash. */
  readonly hashAlg: string;
}

/** True when this version knows how to verify a row with this format version and hash algorithm. */
export function knownChainAlg(chainVer: number, hashAlg: string): boolean {
  return chainVer === CHAIN_FORMAT && KNOWN_HASH_ALGS.has(hashAlg);
}

/**
 * The row hash under the algorithm the row names. The format version and algorithm are part of the
 * hashed body, so changing either one changes the hash. Throws for an unknown algorithm; callers
 * that read untrusted rows check knownChainAlg first.
 */
export function eventHash(prevHash: Uint8Array, e: JournalEvent): Buffer {
  if (!knownChainAlg(e.chainVer, e.hashAlg)) throw new RangeError('unknown chain format or hash algorithm');
  const body = canonicalize({ v: e.chainVer, alg: e.hashAlg, seq: e.seq, ts: e.ts, actor: e.actorId, type: e.type, ref: e.ref, payload: e.payload });
  switch (e.hashAlg) {
    case HASH_SHA256:
      return sha256(Buffer.concat([prevHash, Buffer.from(body, 'utf8')]));
    default:
      throw new RangeError('unknown hash algorithm');
  }
}

/** Returns the latest journal sequence number and chain head hash. */
export function readHead(store: Store): { seq: number; hash: Buffer } {
  const row = store.get('SELECT seq, hash FROM journal ORDER BY seq DESC LIMIT 1');
  return row ? { seq: num(row.seq), hash: bytes(row.hash) } : { seq: 0, hash: GENESIS };
}

/** Append one event. Must run inside Store.tx so the head read and the insert are atomic. */
export function appendEvent(store: Store, e: Omit<JournalEvent, 'seq' | 'chainVer' | 'hashAlg'>): { seq: number; hash: Buffer; prevHash: Buffer } {
  const head = readHead(store);
  const event: JournalEvent = { ...e, seq: head.seq + 1, chainVer: CHAIN_FORMAT, hashAlg: HASH_SHA256 };
  const hash = eventHash(head.hash, event);
  store.run(
    'INSERT INTO journal(seq, prev_hash, hash, ts, actor_id, type, ref, payload, chain_ver, hash_alg) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    event.seq, head.hash, hash, event.ts, event.actorId, event.type, event.ref, canonicalize(event.payload), event.chainVer, event.hashAlg,
  );
  return { seq: event.seq, hash, prevHash: head.hash };
}

/** Verified journal row together with its canonical payload text and hashes. */
export interface ChainRow {
  readonly event: JournalEvent;
  readonly payloadText: string;
  readonly prevHash: Buffer;
  readonly hash: Buffer;
}

/** Integrity defect found while walking the journal hash chain. */
export interface ChainProblem {
  readonly code: 'CHAIN_GAP' | 'CHAIN_LINK' | 'CHAIN_HASH' | 'CHAIN_ALG_UNKNOWN' | 'PAYLOAD_NOT_CANONICAL' | 'PAYLOAD_NOT_JSON';
  readonly seq: number;
  readonly message: string;
}

function parseRowPayload(seq: number, payloadText: string, problems: ChainProblem[]): Json | null {
  try {
    const payload = JSON.parse(payloadText) as Json;
    if (canonicalSafe(payload) !== payloadText) {
      problems.push({ code: 'PAYLOAD_NOT_CANONICAL', seq, message: `row ${seq} payload is not in canonical form` });
    }
    return payload;
  } catch {
    problems.push({ code: 'PAYLOAD_NOT_JSON', seq, message: `row ${seq} payload is not valid JSON` });
    return null;
  }
}

interface RowHashCheck { readonly r: Row; readonly seq: number; readonly payload: Json; readonly prevHash: Buffer; readonly hash: Buffer; }

function checkRowHash(ctx: RowHashCheck, problems: ChainProblem[]): JournalEvent {
  const { r, seq, payload, prevHash, hash } = ctx;
  const chainVer = typeof r.chain_ver === 'bigint' ? Number(r.chain_ver) : r.chain_ver;
  const hashAlg = r.hash_alg;
  const event: JournalEvent = {
    seq, ts: str(r.ts), actorId: num(r.actor_id), type: str(r.type), ref: str(r.ref),
    payload, chainVer: chainVer as number, hashAlg: typeof hashAlg === 'string' ? hashAlg : '',
  };
  if (typeof chainVer !== 'number' || typeof hashAlg !== 'string' || !knownChainAlg(chainVer, hashAlg)) {
    problems.push({ code: 'CHAIN_ALG_UNKNOWN', seq, message: `row ${seq} names chain format ${String(chainVer)} with hash algorithm ${String(hashAlg)}, which this version does not know` });
  } else if (!safeHashMatches(prevHash, event, hash)) {
    problems.push({ code: 'CHAIN_HASH', seq, message: `row ${seq} content does not match its hash (edited after it was written)` });
  }
  return event;
}

/** Walk the journal in order, yielding each row with any chain problem found at that row. */
export function* walkChain(store: Store): Generator<{ row: ChainRow | null; problems: ChainProblem[] }> {
  let expectedSeq = 1;
  let prev = GENESIS;
  for (const r of store.stmt('SELECT seq, prev_hash, hash, ts, actor_id, type, ref, payload, chain_ver, hash_alg FROM journal ORDER BY seq').iterate()) {
    const problems: ChainProblem[] = [];
    const seq = num(r.seq);
    const payloadText = str(r.payload);
    if (seq !== expectedSeq) problems.push({ code: 'CHAIN_GAP', seq, message: `expected journal row ${expectedSeq}, found ${seq}` });
    const prevHash = bytes(r.prev_hash);
    const hash = bytes(r.hash);
    if (!prevHash.equals(prev)) problems.push({ code: 'CHAIN_LINK', seq, message: `row ${seq} does not point at the hash of the row before it` });
    const payload = parseRowPayload(seq, payloadText, problems);
    if (payload === null) {
      yield { row: null, problems };
    } else {
      const event = checkRowHash({ r, seq, payload, prevHash, hash }, problems);
      yield { row: { event, payloadText, prevHash, hash }, problems };
    }
    expectedSeq = seq + 1;
    prev = hash;
  }
}

function safeHashMatches(prevHash: Buffer, event: JournalEvent, hash: Buffer): boolean {
  try {
    return eventHash(prevHash, event).equals(hash);
  } catch {
    return false;
  }
}

function canonicalSafe(v: Json): string | null {
  try {
    return canonicalize(v);
  } catch {
    return null;
  }
}
