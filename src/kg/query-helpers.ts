/**
 * Pure bounded-input, FTS5-safe tokenization, and enum-filter helpers for kg-index (FM-026, FM-029).
 */
import { fail } from '../core/errors.ts';
import { KG_EDGE_TYPES, KG_NODE_TYPES, type KgEdgeType, type KgNodeType, type KgSearchHit } from './types.ts';

/** Raw SQLite node row shape from kg_nodes. */
export interface KgIndexNodeRow {
  readonly id: string;
  readonly client_id: string;
  readonly node_type: KgNodeType;
  readonly title: string;
  readonly body: string;
  readonly source_sha256: string;
  readonly ref: string | null;
}

/** Raw SQLite edge row shape from kg_edges. */
export interface KgIndexEdgeRow {
  readonly from_id: string;
  readonly to_id: string;
  readonly edge_type: KgEdgeType;
  readonly source_sha256: string;
}

/** Validates a finite integer option within [min, max] (FM-029). */
export function assertBoundedInt(
  raw: number | undefined,
  fallback: number,
  bounds: { readonly min: number; readonly max: number; readonly label: string },
): number {
  const val = raw ?? fallback;
  if (!Number.isFinite(val) || !Number.isInteger(val) || val < bounds.min || val > bounds.max) {
    fail('INVALID_INPUT', `${bounds.label} must be a finite integer between ${bounds.min} and ${bounds.max}`);
  }
  return val;
}

/** Splits a search query into alphanumeric/underscore/hyphen tokens in O(n) time. */
export function tokenizeKgQuery(raw: string): string[] {
  const tokens: string[] = [];
  let current = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i] ?? '';
    if (/[a-zA-Z0-9_-]/.test(ch)) {
      current += ch;
    } else if (current.length > 0) {
      tokens.push(current);
      current = '';
    }
  }
  if (current.length > 0) tokens.push(current);
  return tokens.slice(0, 16);
}

/** Builds an operator-safe quoted FTS5 MATCH expression (never passes raw FTS5 syntax). */
export function buildSafeFtsMatch(tokens: readonly string[], joiner: 'AND' | 'OR'): string {
  return tokens.map((t) => `"${t.replace(/"/g, '""')}"`).join(` ${joiner} `);
}

/** Validates optional nodeTypes filter against KG_NODE_TYPES. */
export function validateNodeTypeFilter(types: readonly KgNodeType[] | undefined): ReadonlySet<string> | null {
  if (types === undefined || types.length === 0) return null;
  const set = new Set<string>();
  for (const t of types) {
    if (!KG_NODE_TYPES.has(t)) fail('INVALID_INPUT', `invalid nodeType filter: "${t}"`);
    set.add(t);
  }
  return set;
}

/** Validates optional edgeTypes filter against KG_EDGE_TYPES. */
export function validateEdgeTypeFilter(types: readonly KgEdgeType[] | undefined): ReadonlySet<string> | null {
  if (types === undefined || types.length === 0) return null;
  const set = new Set<string>();
  for (const t of types) {
    if (!KG_EDGE_TYPES.has(t)) fail('INVALID_INPUT', `invalid edgeType filter: "${t}"`);
    set.add(t);
  }
  return set;
}

/** Maps a SQLite kg_nodes row + score to a grounded KgSearchHit. */
export function nodeRowToHit(row: KgIndexNodeRow, score: number): KgSearchHit {
  const src = row.body.trim() !== '' ? row.body.trim() : row.title.trim();
  const snippet = src.length <= 180 ? src : `${src.slice(0, 177)}...`;
  return {
    nodeId: row.id,
    clientId: row.client_id,
    nodeType: row.node_type,
    title: row.title,
    snippet,
    score,
    sourceSha256: row.source_sha256,
    ...(row.ref !== null ? { ref: row.ref } : {}),
    sanitized: true,
  };
}

function colStr(v: unknown, fb = ''): string {
  return typeof v === 'string' ? v : fb;
}

/** Raw column shape returned by node:sqlite for kg_nodes queries. */
export interface RawKgNodeCols {
  readonly id?: unknown;
  readonly client_id?: unknown;
  readonly node_type?: unknown;
  readonly title?: unknown;
  readonly body?: unknown;
  readonly source_sha256?: unknown;
  readonly ref?: unknown;
}

/** Maps a raw SQLite record into a typed KgIndexNodeRow. */
export function toKgNodeRow(r: RawKgNodeCols): KgIndexNodeRow {
  return {
    id: colStr(r['id']),
    client_id: colStr(r['client_id']),
    node_type: colStr(r['node_type'], 'document') as KgIndexNodeRow['node_type'],
    title: colStr(r['title']),
    body: colStr(r['body']),
    source_sha256: colStr(r['source_sha256']),
    ref: typeof r['ref'] === 'string' ? r['ref'] : null,
  };
}

/** Raw column shape returned by node:sqlite for kg_edges queries. */
export interface RawKgEdgeCols {
  readonly from_id?: unknown;
  readonly to_id?: unknown;
  readonly edge_type?: unknown;
  readonly source_sha256?: unknown;
}

/** Maps a raw SQLite record into a typed KgIndexEdgeRow. */
export function toKgEdgeRow(r: RawKgEdgeCols): KgIndexEdgeRow {
  return {
    from_id: colStr(r['from_id']),
    to_id: colStr(r['to_id']),
    edge_type: colStr(r['edge_type'], 'cites') as KgIndexEdgeRow['edge_type'],
    source_sha256: colStr(r['source_sha256']),
  };
}
