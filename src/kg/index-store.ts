/**
 * Disposable, 100% rebuildable per-client Knowledge Graph index (kg-index) with SQLite FTS5
 * full-text search and deterministic cycle-safe 2-hop BFS traversal (ADR 0016 §4-§5, §8).
 */
import { existsSync, lstatSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { canonicalize } from '../core/canonical.ts';
import { fail } from '../core/errors.ts';
import { sha256, toHex } from '../core/hash.ts';
import type { KgAuthoredStore } from './authored.ts';
import {
  assertBoundedInt,
  buildSafeFtsMatch,
  nodeRowToHit,
  tokenizeKgQuery,
  validateEdgeTypeFilter,
  validateNodeTypeFilter,
  type KgIndexEdgeRow,
  toKgEdgeRow,
  toKgNodeRow,
  type KgIndexNodeRow,
} from './query-helpers.ts';
import type {
  KgNeighbor,
  KgNeighborsOptions,
  KgNeighborsResult,
  KgRebuildSummary,
  KgSearchHit,
  KgSearchOptions,
} from './types.ts';

const MAX_HOPS_CAP = 2;
const DEFAULT_SEARCH_LIMIT = 20;
const MAX_SEARCH_LIMIT = 100;
const DEFAULT_NEIGHBOR_LIMIT = 50;
const MAX_NEIGHBOR_LIMIT = 200;

const INDEX_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS kg_index_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  client_id TEXT NOT NULL,
  authored_head_seq INTEGER NOT NULL,
  authored_head_hash TEXT NOT NULL,
  content_digest TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS kg_nodes (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  node_type TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  source_sha256 TEXT NOT NULL,
  ref TEXT,
  seq INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS kg_edges (
  id TEXT PRIMARY KEY,
  from_id TEXT NOT NULL,
  to_id TEXT NOT NULL,
  edge_type TEXT NOT NULL,
  rationale TEXT NOT NULL,
  source_sha256 TEXT NOT NULL,
  seq INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS kg_edges_from_idx ON kg_edges(from_id);
CREATE INDEX IF NOT EXISTS kg_edges_to_idx ON kg_edges(to_id);

CREATE VIRTUAL TABLE IF NOT EXISTS kg_fts USING fts5(
  node_id UNINDEXED,
  title,
  body,
  tokenize='unicode61 remove_diacritics 2'
);
`;

interface FtsRow extends KgIndexNodeRow {
  readonly rank: number;
}

function toFtsRow(r: Record<string, unknown>): FtsRow {
  return { ...toKgNodeRow(r), rank: Number(r['rank'] ?? 0) };
}

function assertIndexClientMeta(db: DatabaseSync, cleanClient: string): void {
  const meta = db.prepare('SELECT client_id FROM kg_index_meta WHERE id = 1').get() as { client_id: string } | undefined;
  if (meta !== undefined && meta.client_id !== cleanClient) {
    db.close();
    fail('NOT_ALLOWED', `kg-index belongs to client "${meta.client_id}", refusing access as "${cleanClient}"`);
  }
}

/** Rebuildable SQLite FTS5 + graph-traversal index derived solely from kg-authored. */
export class KgIndexStore {
  readonly path: string;
  readonly clientId: string;
  private readonly db: DatabaseSync;

  private constructor(indexPath: string, clientId: string, db: DatabaseSync) {
    this.path = indexPath;
    this.clientId = clientId;
    this.db = db;
  }

  /** Opens or initializes a per-client kg-index SQLite database. */
  static open(indexPath: string, clientId: string): KgIndexStore {
    const cleanClient = clientId.trim();
    if (cleanClient === '') fail('INVALID_INPUT', 'clientId must be non-empty');
    if (existsSync(indexPath) && lstatSync(indexPath).isSymbolicLink()) {
      fail('NOT_ALLOWED', `refusing symlink kg-index path: ${indexPath}`);
    }
    mkdirSync(dirname(indexPath), { recursive: true });
    const db = new DatabaseSync(indexPath);
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec(INDEX_SCHEMA_SQL);
    assertIndexClientMeta(db, cleanClient);
    return new KgIndexStore(indexPath, cleanClient, db);
  }

  /** Opens an existing per-client kg-index strictly read-only (for airgapped MCP tools). */
  static openReadOnly(indexPath: string, clientId: string): KgIndexStore {
    const cleanClient = clientId.trim();
    if (cleanClient === '') fail('INVALID_INPUT', 'clientId must be non-empty');
    if (existsSync(indexPath) && lstatSync(indexPath).isSymbolicLink()) {
      fail('NOT_ALLOWED', `refusing symlink kg-index path: ${indexPath}`);
    }
    const db = new DatabaseSync(indexPath, { readOnly: true });
    assertIndexClientMeta(db, cleanClient);
    return new KgIndexStore(indexPath, cleanClient, db);
  }

  /** Closes the underlying SQLite connection. */
  close(): void {
    this.db.close();
  }

  /** Returns current index metadata or null before first rebuild. */
  meta(): { readonly clientId: string; readonly headSeq: number; readonly headHash: string; readonly contentDigest: string } | null {
    const row = this.db
      .prepare('SELECT client_id, authored_head_seq, authored_head_hash, content_digest FROM kg_index_meta WHERE id = 1')
      .get() as { client_id: string; authored_head_seq: number; authored_head_hash: string; content_digest: string } | undefined;
    if (row === undefined) return null;
    return {
      clientId: row.client_id,
      headSeq: row.authored_head_seq,
      headHash: row.authored_head_hash,
      contentDigest: row.content_digest,
    };
  }

  /** True when the derived index is behind or differs from kg-authored's current head. */
  isStale(authored: KgAuthoredStore): boolean {
    const m = this.meta();
    if (m === null) return true;
    const h = authored.head();
    return m.headSeq !== h.seq || m.headHash !== h.hash;
  }

  /** Wipes and deterministically rebuilds the entire index from kg-authored alone. */
  rebuildFromAuthored(authored: KgAuthoredStore): KgRebuildSummary {
    if (authored.clientId !== this.clientId) {
      fail('NOT_ALLOWED', `cannot rebuild index for "${this.clientId}" from "${authored.clientId}"`);
    }
    const nodes = authored.listNodes();
    const edges = authored.listEdges();
    const head = authored.head();
    const contentDigest = toHex(
      sha256(
        canonicalize({
          clientId: this.clientId,
          headSeq: head.seq,
          headHash: head.hash,
          nodes: nodes.map((n) => [n.id, n.seq, n.hash]),
          edges: edges.map((e) => [e.id, e.seq, e.hash]),
        }),
      ),
    );
    this.writeIndexTransaction(nodes, edges, head, contentDigest);
    return {
      clientId: this.clientId,
      nodeCount: nodes.length,
      edgeCount: edges.length,
      headSeq: head.seq,
      headHash: head.hash,
      contentDigest,
    };
  }

  /** Searches indexed nodes for this client via FTS5 BM25 + exact ref/id boost. */
  search(query: string, opts: KgSearchOptions = {}): readonly KgSearchHit[] {
    if (opts.clientId !== undefined && opts.clientId.trim() !== this.clientId) {
      fail('NOT_ALLOWED', `cross-client search refused: index is "${this.clientId}", requested "${opts.clientId}"`);
    }
    const limit = assertBoundedInt(opts.limit, DEFAULT_SEARCH_LIMIT, { min: 1, max: MAX_SEARCH_LIMIT, label: 'limit' });
    const typeFilter = validateNodeTypeFilter(opts.nodeTypes);
    const trimmed = query.trim();
    if (trimmed === '') return [];
    const hits = new Map<string, KgSearchHit>();
    this.collectExactMatches(trimmed, typeFilter, hits);
    const tokens = tokenizeKgQuery(trimmed);
    if (tokens.length > 0 && hits.size < limit) {
      this.collectFtsMatches(tokens, typeFilter, limit, hits);
    }
    return [...hits.values()].slice(0, limit);
  }

  /** Deterministic breadth-first graph traversal up to maxHops <= 2 with cycle protection. */
  getNeighbors(nodeId: string, opts: KgNeighborsOptions = {}): KgNeighborsResult {
    const cleanId = nodeId.trim();
    if (cleanId === '') fail('INVALID_INPUT', 'nodeId must be non-empty');
    const maxHops = assertBoundedInt(opts.maxHops, MAX_HOPS_CAP, { min: 1, max: MAX_HOPS_CAP, label: 'maxHops' });
    const limit = assertBoundedInt(opts.limit, DEFAULT_NEIGHBOR_LIMIT, { min: 1, max: MAX_NEIGHBOR_LIMIT, label: 'limit' });
    const edgeFilter = validateEdgeTypeFilter(opts.edgeTypes);
    if (this.getNodeRow(cleanId) === null) fail('NOT_FOUND', `node not found in kg-index: "${cleanId}"`);
    const visited = new Set<string>([cleanId]);
    const neighbors: KgNeighbor[] = [];
    let frontier: string[] = [cleanId];
    let truncated = false;
    for (let hop = 1; hop <= maxHops && frontier.length > 0 && !truncated; hop++) {
      const step = this.expandHop(frontier, { hop, edgeFilter, visited, remaining: limit - neighbors.length });
      neighbors.push(...step.found);
      frontier = step.nextFrontier;
      if (step.truncated) truncated = true;
    }
    return { rootId: cleanId, clientId: this.clientId, maxHops, neighbors, truncated, totalVisited: visited.size };
  }

  private writeIndexTransaction(
    nodes: ReturnType<KgAuthoredStore['listNodes']>,
    edges: ReturnType<KgAuthoredStore['listEdges']>,
    head: { readonly seq: number; readonly hash: string },
    contentDigest: string,
  ): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.exec('DELETE FROM kg_fts; DELETE FROM kg_edges; DELETE FROM kg_nodes; DELETE FROM kg_index_meta;');
      const insNode = this.db.prepare(
        'INSERT INTO kg_nodes (id, client_id, node_type, title, body, source_sha256, ref, seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      );
      const insFts = this.db.prepare('INSERT INTO kg_fts (node_id, title, body) VALUES (?, ?, ?)');
      for (const n of nodes) {
        insNode.run(n.id, n.clientId, n.nodeType, n.title, n.body, n.sourceSha256, n.ref ?? null, n.seq);
        insFts.run(n.id, n.title, n.body);
      }
      const insEdge = this.db.prepare(
        'INSERT INTO kg_edges (id, from_id, to_id, edge_type, rationale, source_sha256, seq) VALUES (?, ?, ?, ?, ?, ?, ?)',
      );
      for (const e of edges) {
        insEdge.run(e.id, e.fromId, e.toId, e.edgeType, e.rationale, e.sourceSha256, e.seq);
      }
      this.db
        .prepare(
          'INSERT INTO kg_index_meta (id, client_id, authored_head_seq, authored_head_hash, content_digest) VALUES (1, ?, ?, ?, ?)',
        )
        .run(this.clientId, head.seq, head.hash, contentDigest);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  private getNodeRow(id: string): KgIndexNodeRow | null {
    const row = this.db
      .prepare('SELECT id, client_id, node_type, title, body, source_sha256, ref FROM kg_nodes WHERE id = ? AND client_id = ?')
      .get(id, this.clientId) as KgIndexNodeRow | undefined;
    return row ?? null;
  }

  private collectExactMatches(query: string, typeFilter: ReadonlySet<string> | null, out: Map<string, KgSearchHit>): void {
    const rows = this.db
      .prepare('SELECT id, client_id, node_type, title, body, source_sha256, ref FROM kg_nodes WHERE client_id = ? AND (id = ? OR ref = ?)')
      .all(this.clientId, query, query).map(toKgNodeRow);
    for (const row of rows) {
      if (typeFilter !== null && !typeFilter.has(row.node_type)) continue;
      out.set(row.id, nodeRowToHit(row, 100));
    }
  }

  private collectFtsMatches(
    tokens: readonly string[],
    typeFilter: ReadonlySet<string> | null,
    limit: number,
    out: Map<string, KgSearchHit>,
  ): void {
    const rows = this.selectFtsRows(tokens, limit * 2);
    for (const row of rows) {
      if (out.size >= limit) break;
      const allowed = typeFilter === null || typeFilter.has(row.node_type);
      if (!out.has(row.id) && allowed) {
        out.set(row.id, nodeRowToHit(row, Number((1 / (1 + Math.abs(row.rank))).toFixed(6))));
      }
    }
  }

  private selectFtsRows(tokens: readonly string[], maxRows: number): FtsRow[] {
    const andRows = this.runFtsQuery(buildSafeFtsMatch(tokens, 'AND'), maxRows);
    return andRows.length > 0 || tokens.length === 1 ? andRows : this.runFtsQuery(buildSafeFtsMatch(tokens, 'OR'), maxRows);
  }

  private runFtsQuery(matchExpr: string, limit: number): FtsRow[] {
    return this.db
      .prepare(
        `SELECT n.id, n.client_id, n.node_type, n.title, n.body, n.source_sha256, n.ref, bm25(kg_fts) AS rank
         FROM kg_fts
         JOIN kg_nodes n ON n.id = kg_fts.node_id
         WHERE kg_fts MATCH ? AND n.client_id = ?
         ORDER BY rank ASC, n.seq ASC
         LIMIT ?`,
      )
      .all(matchExpr, this.clientId, limit).map(toFtsRow);
  }

  private resolveNeighborCandidate(
    cur: string,
    edge: KgIndexEdgeRow,
    ctx: { readonly hop: number; readonly edgeFilter: ReadonlySet<string> | null; readonly visited: Set<string> },
  ): KgNeighbor | null {
    if (ctx.edgeFilter !== null && !ctx.edgeFilter.has(edge.edge_type)) return null;
    const direction: 'out' | 'in' = edge.from_id === cur ? 'out' : 'in';
    const targetId = direction === 'out' ? edge.to_id : edge.from_id;
    if (ctx.visited.has(targetId)) return null;
    const target = this.getNodeRow(targetId);
    if (target === null) return null;
    return {
      nodeId: target.id,
      nodeType: target.node_type,
      title: target.title,
      hop: ctx.hop,
      viaEdgeType: edge.edge_type,
      direction,
      fromId: edge.from_id,
      toId: edge.to_id,
      sourceSha256: edge.source_sha256,
    };
  }

  private expandNodeEdges(
    cur: string,
    ctx: { readonly hop: number; readonly edgeFilter: ReadonlySet<string> | null; readonly visited: Set<string>; readonly remaining: number },
    out: { readonly found: KgNeighbor[]; readonly nextFrontier: string[] },
  ): boolean {
    const edges = this.db
      .prepare('SELECT from_id, to_id, edge_type, source_sha256 FROM kg_edges WHERE from_id = ? OR to_id = ? ORDER BY seq ASC')
      .all(cur, cur).map(toKgEdgeRow);
    for (const e of edges) {
      const candidate = this.resolveNeighborCandidate(cur, e, ctx);
      if (candidate === null) continue;
      if (out.found.length >= ctx.remaining) return true;
      ctx.visited.add(candidate.nodeId);
      out.nextFrontier.push(candidate.nodeId);
      out.found.push(candidate);
    }
    return false;
  }

  private expandHop(
    frontier: readonly string[],
    ctx: { readonly hop: number; readonly edgeFilter: ReadonlySet<string> | null; readonly visited: Set<string>; readonly remaining: number },
  ): { readonly found: KgNeighbor[]; readonly nextFrontier: string[]; readonly truncated: boolean } {
    const found: KgNeighbor[] = [];
    const nextFrontier: string[] = [];
    for (const cur of [...frontier].sort()) {
      if (this.expandNodeEdges(cur, ctx, { found, nextFrontier })) {
        return { found, nextFrontier, truncated: true };
      }
    }
    return { found, nextFrontier, truncated: false };
  }
}
