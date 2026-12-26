/**
 * Append-only hash-chained per-client Knowledge Graph authored store (ADR 0016).
 * Every node and edge is sanitized via the zero-LLM sanitizer and SHA-256 chained.
 */
import { existsSync, lstatSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { canonicalize } from '../core/canonical.ts';
import { fail } from '../core/errors.ts';
import { sha256, toHex } from '../core/hash.ts';
import { sanitizeKgText } from './sanitize.ts';
import {
  KG_EDGE_TYPES,
  KG_GENESIS_HASH,
  KG_NODE_TYPES,
  type AppendKgEdgeInput,
  type AppendKgNodeInput,
  type KgAuthoredEntry,
  type KgChainVerification,
  type KgEdgeRecord,
  type KgNodeRecord,
} from './types.ts';

const SHA256_RE = /^[0-9a-f]{64}$/;

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS kg_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  client_id TEXT NOT NULL,
  format_version INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS kg_entries (
  seq INTEGER PRIMARY KEY CHECK (seq >= 1),
  id TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('node', 'edge')),
  prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL UNIQUE,
  timestamp TEXT NOT NULL,
  actor TEXT NOT NULL,
  client_id TEXT NOT NULL,
  source_sha256 TEXT NOT NULL,
  payload_json TEXT NOT NULL
) STRICT;

CREATE TRIGGER IF NOT EXISTS kg_entries_no_update
BEFORE UPDATE ON kg_entries
BEGIN
  SELECT RAISE(ABORT, 'kg_entries is append-only');
END;

CREATE TRIGGER IF NOT EXISTS kg_entries_no_delete
BEFORE DELETE ON kg_entries
BEGIN
  SELECT RAISE(ABORT, 'kg_entries is append-only');
END;
`;

interface RawEntryRow {
  readonly seq: number;
  readonly id: string;
  readonly prev_hash: string;
  readonly hash: string;
  readonly client_id: string;
  readonly payload_json: string;
}

function assertNonEmpty(val: string, field: string): string {
  const trimmed = val.trim();
  if (trimmed === '') fail('INVALID_INPUT', `${field} must be non-empty`);
  return trimmed;
}

function resolveSourceSha256(raw: string | undefined, fallbackSeed: string): string {
  if (raw === undefined) return toHex(sha256(fallbackSeed));
  const clean = raw.trim().toLowerCase();
  if (!SHA256_RE.test(clean)) fail('INVALID_INPUT', 'sourceSha256 must be a 64-char lowercase hex SHA-256');
  return clean;
}

function sanitizeMetadata(meta: Readonly<Record<string, string>> | undefined): Record<string, string> | undefined {
  if (meta === undefined) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(meta)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    out[sanitizeKgText(k).cleanText] = sanitizeKgText(v).cleanText;
  }
  return out;
}

function computeEntryHash(entryWithoutHash: object): string {
  return toHex(sha256(canonicalize(entryWithoutHash)));
}

function colStr(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function toRawEntryRow(rec: Record<string, unknown>): RawEntryRow {
  return {
    seq: Number(rec['seq']),
    id: colStr(rec['id']),
    prev_hash: colStr(rec['prev_hash']),
    hash: colStr(rec['hash']),
    client_id: colStr(rec['client_id']),
    payload_json: colStr(rec['payload_json']),
  };
}

function verifyPayloadIntegrity(row: RawEntryRow, errs: string[]): void {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(row.payload_json) as Record<string, unknown>;
  } catch {
    errs.push(`corrupt payload_json at seq ${row.seq}`);
    return;
  }
  if (parsed['sanitized'] !== true) errs.push(`unsanitized record at seq ${row.seq}`);
  if (parsed['id'] !== row.id || parsed['hash'] !== row.hash) {
    errs.push(`envelope mismatch at seq ${row.seq}`);
  }
  const withoutHash: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(parsed)) {
    if (k !== 'hash') withoutHash[k] = v;
  }
  if (computeEntryHash(withoutHash) !== row.hash) {
    errs.push(`hash mismatch at seq ${row.seq}: tampered entry`);
  }
}

function verifySingleRow(
  row: RawEntryRow,
  expectedSeq: number,
  expectedPrev: string,
  expectedClientId: string,
): string[] {
  const errs: string[] = [];
  if (row.seq !== expectedSeq) errs.push(`seq mismatch at ${row.seq}: expected ${expectedSeq}`);
  if (row.prev_hash !== expectedPrev) errs.push(`prevHash mismatch at seq ${row.seq}`);
  if (row.client_id !== expectedClientId) errs.push(`cross-client contamination at seq ${row.seq}`);
  verifyPayloadIntegrity(row, errs);
  return errs;
}

/** Append-only hash-chained SQLite store for one client engagement's authored KG records. */
export class KgAuthoredStore {
  readonly path: string;
  readonly clientId: string;
  private readonly db: DatabaseSync;

  private constructor(dbPath: string, clientId: string, db: DatabaseSync) {
    this.path = dbPath;
    this.clientId = clientId;
    this.db = db;
  }

  /** Opens or initializes a per-client kg-authored SQLite store, enforcing client isolation. */
  static open(dbPath: string, clientId: string): KgAuthoredStore {
    const cleanClient = assertNonEmpty(clientId, 'clientId');
    if (existsSync(dbPath) && lstatSync(dbPath).isSymbolicLink()) {
      fail('NOT_ALLOWED', `refusing symlink kg-authored path: ${dbPath}`);
    }
    mkdirSync(dirname(dbPath), { recursive: true });
    const db = new DatabaseSync(dbPath);
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
    db.exec(SCHEMA_SQL);
    const meta = db.prepare('SELECT client_id FROM kg_meta WHERE id = 1').get() as { client_id: string } | undefined;
    if (meta === undefined) {
      db.prepare('INSERT INTO kg_meta (id, client_id, format_version) VALUES (1, ?, 1)').run(cleanClient);
    } else if (meta.client_id !== cleanClient) {
      db.close();
      fail('NOT_ALLOWED', `kg-authored belongs to client "${meta.client_id}", refusing access as "${cleanClient}"`);
    }
    return new KgAuthoredStore(dbPath, cleanClient, db);
  }

  /** Closes the underlying SQLite connection. */
  close(): void {
    this.db.close();
  }

  /** Returns the current chain head sequence number and SHA-256 hash. */
  head(): { readonly seq: number; readonly hash: string } {
    const row = this.db
      .prepare('SELECT seq, hash FROM kg_entries ORDER BY seq DESC LIMIT 1')
      .get() as { seq: number; hash: string } | undefined;
    return row === undefined ? { seq: 0, hash: KG_GENESIS_HASH } : { seq: row.seq, hash: row.hash };
  }

  /** Looks up a single node by ID, or returns null when absent. */
  getNode(id: string): KgNodeRecord | null {
    const row = this.db
      .prepare("SELECT payload_json FROM kg_entries WHERE id = ? AND kind = 'node'")
      .get(id) as { payload_json: string } | undefined;
    return row === undefined ? null : (JSON.parse(row.payload_json) as KgNodeRecord);
  }

  /** Appends a sanitized, hash-chained node record to this client's kg-authored store. */
  appendNode(input: AppendKgNodeInput): KgNodeRecord {
    this.assertClientMatches(input.clientId);
    if (!KG_NODE_TYPES.has(input.nodeType)) fail('INVALID_INPUT', `invalid nodeType: "${input.nodeType}"`);
    const actor = assertNonEmpty(input.actor, 'actor');
    const title = assertNonEmpty(sanitizeKgText(input.title).cleanText, 'title');
    const body = sanitizeKgText(input.body).cleanText;
    const prev = this.head();
    const seq = prev.seq + 1;
    const id = input.id !== undefined ? assertNonEmpty(input.id, 'id') : `node:${seq}`;
    const cleanMeta = sanitizeMetadata(input.metadata);
    const unsigned: Omit<KgNodeRecord, 'hash'> = {
      id,
      kind: 'node',
      seq,
      prevHash: prev.hash,
      timestamp: input.timestamp ?? new Date().toISOString(),
      actor,
      clientId: this.clientId,
      nodeType: input.nodeType,
      title,
      body,
      sourceSha256: resolveSourceSha256(input.sourceSha256, `${id}:${title}:${body}`),
      sanitized: true,
      ...(input.ref !== undefined ? { ref: input.ref.trim() } : {}),
      ...(cleanMeta !== undefined ? { metadata: cleanMeta } : {}),
    };
    const record: KgNodeRecord = { ...unsigned, hash: computeEntryHash(unsigned) };
    this.insertEntry(record);
    return record;
  }

  /** Appends a sanitized, hash-chained directed edge connecting two existing nodes in this client store. */
  appendEdge(input: AppendKgEdgeInput): KgEdgeRecord {
    this.assertClientMatches(input.clientId);
    if (!KG_EDGE_TYPES.has(input.edgeType)) fail('INVALID_INPUT', `invalid edgeType: "${input.edgeType}"`);
    const actor = assertNonEmpty(input.actor, 'actor');
    const fromId = assertNonEmpty(input.fromId, 'fromId');
    const toId = assertNonEmpty(input.toId, 'toId');
    if (this.getNode(fromId) === null) fail('NOT_FOUND', `fromId node not found: "${fromId}"`);
    if (this.getNode(toId) === null) fail('NOT_FOUND', `toId node not found: "${toId}"`);
    const rationale = sanitizeKgText(input.rationale).cleanText;
    const prev = this.head();
    const seq = prev.seq + 1;
    const id = input.id !== undefined ? assertNonEmpty(input.id, 'id') : `edge:${seq}`;
    const unsigned: Omit<KgEdgeRecord, 'hash'> = {
      id,
      kind: 'edge',
      seq,
      prevHash: prev.hash,
      timestamp: input.timestamp ?? new Date().toISOString(),
      actor,
      clientId: this.clientId,
      edgeType: input.edgeType,
      fromId,
      toId,
      rationale,
      sourceSha256: resolveSourceSha256(input.sourceSha256, `${fromId}->${toId}:${input.edgeType}:${rationale}`),
      sanitized: true,
    };
    const record: KgEdgeRecord = { ...unsigned, hash: computeEntryHash(unsigned) };
    this.insertEntry(record);
    return record;
  }

  /** Lists all authored entries in canonical sequence order. */
  listEntries(): readonly KgAuthoredEntry[] {
    const rows = this.db.prepare('SELECT payload_json FROM kg_entries ORDER BY seq ASC').all();
    return rows.map((r) => JSON.parse(colStr(r['payload_json'])) as KgAuthoredEntry);
  }

  /** Lists all authored nodes in canonical sequence order. */
  listNodes(): readonly KgNodeRecord[] {
    return this.listEntries().filter((e): e is KgNodeRecord => e.kind === 'node');
  }

  /** Lists all authored edges in canonical sequence order. */
  listEdges(): readonly KgEdgeRecord[] {
    return this.listEntries().filter((e): e is KgEdgeRecord => e.kind === 'edge');
  }

  /** Verifies the full SHA-256 hash chain, monotonicity, sanitization flags, and client isolation. */
  verifyChain(): KgChainVerification {
    const rows = this.db
      .prepare('SELECT seq, id, prev_hash, hash, client_id, payload_json FROM kg_entries ORDER BY seq ASC')
      .all()
      .map(toRawEntryRow);
    const errors: string[] = [];
    let expectedPrev = KG_GENESIS_HASH;
    let expectedSeq = 1;
    for (const row of rows) {
      errors.push(...verifySingleRow(row, expectedSeq, expectedPrev, this.clientId));
      expectedPrev = row.hash;
      expectedSeq = row.seq + 1;
    }
    const last = rows[rows.length - 1];
    return {
      ok: errors.length === 0,
      clientId: this.clientId,
      count: rows.length,
      headSeq: last?.seq ?? 0,
      headHash: last?.hash ?? KG_GENESIS_HASH,
      errors,
    };
  }

  private assertClientMatches(clientId: string): void {
    if (clientId.trim() !== this.clientId) {
      fail('NOT_ALLOWED', `cross-client write refused: expected "${this.clientId}", got "${clientId}"`);
    }
  }

  private insertEntry(entry: KgAuthoredEntry): void {
    this.db
      .prepare(
        'INSERT INTO kg_entries (seq, id, kind, prev_hash, hash, timestamp, actor, client_id, source_sha256, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        entry.seq,
        entry.id,
        entry.kind,
        entry.prevHash,
        entry.hash,
        entry.timestamp,
        entry.actor,
        entry.clientId,
        entry.sourceSha256,
        canonicalize(entry),
      );
  }
}
