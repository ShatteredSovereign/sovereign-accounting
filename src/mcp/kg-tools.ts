/**
 * Read-only airgapped MCP tools for Per-Client Knowledge Graph retrieval (ADR 0016 §5):
 * - search_workpapers(query, clientId?, limit?, nodeTypes?)
 * - get_neighbors(nodeId, maxHops?, edgeTypes?, limit?)
 */
import { existsSync } from 'node:fs';
import type { Books } from '../core/books.ts';
import { fail } from '../core/errors.ts';
import {
  KG_EDGE_TYPES,
  KG_NODE_TYPES,
  KgIndexStore,
  kgPathsForBooks,
  type KgEdgeType,
  type KgNodeType,
} from '../kg/index.ts';

/** Typed MCP arguments accepted by search_workpapers. */
export interface McpSearchWorkpapersArgs {
  readonly query?: unknown;
  readonly clientId?: unknown;
  readonly limit?: unknown;
  readonly nodeTypes?: unknown;
}

/** Typed MCP arguments accepted by get_neighbors. */
export interface McpGetNeighborsArgs {
  readonly nodeId?: unknown;
  readonly clientId?: unknown;
  readonly maxHops?: unknown;
  readonly limit?: unknown;
  readonly edgeTypes?: unknown;
}

function parseStringArray(raw: unknown, allowed: ReadonlySet<string>, label: string): string[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) fail('INVALID_INPUT', `${label} must be an array of strings`);
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string' || !allowed.has(item)) {
      fail('INVALID_INPUT', `invalid ${label} value: "${String(item)}"`);
    }
    out.push(item);
  }
  return out;
}

function parseOptionalInt(raw: unknown, label: string): number | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || !Number.isInteger(raw)) {
    fail('INVALID_INPUT', `${label} must be a finite integer`);
  }
  return raw;
}

function assertClientScope(expectedClientId: string, requested: unknown): void {
  if (requested === undefined) return;
  if (typeof requested !== 'string' || requested.trim() === '') {
    fail('INVALID_INPUT', 'clientId must be a non-empty string');
  }
  if (requested.trim() !== expectedClientId) {
    fail('NOT_ALLOWED', `cross-client MCP query refused: books belong to "${expectedClientId}", requested "${requested.trim()}"`);
  }
}

/** Read-only MCP tool: searches indexed client workpapers/nodes with grounded SHA-256 citations. */
export function invokeSearchWorkpapers(
  books: Books,
  args: McpSearchWorkpapersArgs,
): Record<string, unknown> {
  const query = typeof args.query === 'string' ? args.query.trim() : fail('INVALID_INPUT', 'search_workpapers requires string "query"');
  const paths = kgPathsForBooks(books.path);
  assertClientScope(paths.clientId, args.clientId);
  const limit = parseOptionalInt(args.limit, 'limit');
  const nodeTypes = parseStringArray(args.nodeTypes, KG_NODE_TYPES, 'nodeTypes') as KgNodeType[] | undefined;
  if (!existsSync(paths.indexPath)) {
    return { clientId: paths.clientId, query, indexed: false, hits: [] };
  }
  const index = KgIndexStore.openReadOnly(paths.indexPath, paths.clientId);
  try {
    const hits = index.search(query, {
      clientId: paths.clientId,
      ...(limit !== undefined ? { limit } : {}),
      ...(nodeTypes !== undefined ? { nodeTypes } : {}),
    });
    return { clientId: paths.clientId, query, indexed: true, meta: index.meta(), hits };
  } finally {
    index.close();
  }
}

/** Read-only MCP tool: deterministic bounded <=2-hop neighbor traversal around a node ID. */
export function invokeGetNeighbors(
  books: Books,
  args: McpGetNeighborsArgs,
): Record<string, unknown> {
  const nodeId = typeof args.nodeId === 'string' ? args.nodeId.trim() : fail('INVALID_INPUT', 'get_neighbors requires string "nodeId"');
  const paths = kgPathsForBooks(books.path);
  assertClientScope(paths.clientId, args.clientId);
  const maxHops = parseOptionalInt(args.maxHops, 'maxHops');
  const limit = parseOptionalInt(args.limit, 'limit');
  const edgeTypes = parseStringArray(args.edgeTypes, KG_EDGE_TYPES, 'edgeTypes') as KgEdgeType[] | undefined;
  if (!existsSync(paths.indexPath)) {
    fail('NOT_FOUND', `kg-index not built yet for client "${paths.clientId}"`);
  }
  const index = KgIndexStore.openReadOnly(paths.indexPath, paths.clientId);
  try {
    const result = index.getNeighbors(nodeId, {
      ...(maxHops !== undefined ? { maxHops } : {}),
      ...(limit !== undefined ? { limit } : {}),
      ...(edgeTypes !== undefined ? { edgeTypes } : {}),
    });
    return { ...result, indexed: true };
  } finally {
    index.close();
  }
}
