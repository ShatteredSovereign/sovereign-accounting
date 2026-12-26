/**
 * CLI subcommands for Per-Client Knowledge Graph (ADR 0016):
 * - sa kg-search <query> [--limit N] [--node-type T] [--json]
 * - sa kg-neighbors <nodeId> [--hops N] [--edge-type T] [--limit N] [--json]
 * - sa kg-verify [--json]
 * - sa kg-rebuild [--json]
 * - sa kg-promote <nodeId> --rationale "..." --as <actor>
 *   | sa kg-promote --approve <proposalId> --reviewer <human>
 *   | sa kg-promote --reject <proposalId> --reviewer <human> --notes "..."
 */
import { dirname, join } from 'node:path';
import {
  FirmKnowledgeStore,
  KG_EDGE_TYPES,
  KG_NODE_TYPES,
  ClientKnowledgeGraph,
  type KgEdgeType,
  type KgNodeType,
} from '../kg/index.ts';
import { arg, need, opt, print, table, UsageError, type Ctx } from './context.ts';

function parseOptionalPosInt(raw: string | undefined, flag: string): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^[1-9][0-9]{0,4}$/.test(raw)) throw new UsageError(`--${flag} must be a positive integer`);
  return Number(raw);
}

function parseNodeTypeOpt(raw: string | undefined): KgNodeType[] | undefined {
  if (raw === undefined) return undefined;
  if (!KG_NODE_TYPES.has(raw)) throw new UsageError(`invalid --node-type "${raw}"`);
  return [raw as KgNodeType];
}

function parseEdgeTypeOpt(raw: string | undefined): KgEdgeType[] | undefined {
  if (raw === undefined) return undefined;
  if (!KG_EDGE_TYPES.has(raw)) throw new UsageError(`invalid --edge-type "${raw}"`);
  return [raw as KgEdgeType];
}

/** `sa kg-search <query> [--limit N] [--node-type T] [--json]` */
export function kgSearchCommand(c: Ctx): number {
  const query = c.args.join(' ').trim();
  if (query === '') throw new UsageError('missing search query');
  const limit = parseOptionalPosInt(opt(c, 'limit'), 'limit');
  const nodeTypes = parseNodeTypeOpt(opt(c, 'node-type'));
  const kg = ClientKnowledgeGraph.open(c.books.path);
  try {
    kg.syncFromBooks(c.books);
    const hits = kg.search(query, {
      ...(limit !== undefined ? { limit } : {}),
      ...(nodeTypes !== undefined ? { nodeTypes } : {}),
    });
    return print(c, { clientId: kg.clientId, query, hits }, () =>
      hits.length === 0
        ? `No KG hits for "${query}" (client: ${kg.clientId})`
        : table(
            ['NODE', 'TYPE', 'SCORE', 'TITLE', 'SHA256'],
            hits.map((h) => [h.nodeId, h.nodeType, h.score.toFixed(3), h.title, h.sourceSha256.slice(0, 12)]),
          ),
    );
  } finally {
    kg.close();
  }
}

/** `sa kg-neighbors <nodeId> [--hops N] [--edge-type T] [--limit N] [--json]` */
export function kgNeighborsCommand(c: Ctx): number {
  const nodeId = arg(c, 0, 'nodeId');
  const maxHops = parseOptionalPosInt(opt(c, 'hops'), 'hops');
  const limit = parseOptionalPosInt(opt(c, 'limit'), 'limit');
  const edgeTypes = parseEdgeTypeOpt(opt(c, 'edge-type'));
  const kg = ClientKnowledgeGraph.open(c.books.path);
  try {
    kg.syncFromBooks(c.books);
    const res = kg.getNeighbors(nodeId, {
      ...(maxHops !== undefined ? { maxHops } : {}),
      ...(limit !== undefined ? { limit } : {}),
      ...(edgeTypes !== undefined ? { edgeTypes } : {}),
    });
    return print(c, res, () =>
      res.neighbors.length === 0
        ? `No neighbors for "${nodeId}" within ${res.maxHops} hop(s).`
        : table(
            ['HOP', 'DIR', 'EDGE', 'NODE', 'TYPE', 'TITLE'],
            res.neighbors.map((n) => [String(n.hop), n.direction, n.viaEdgeType, n.nodeId, n.nodeType, n.title]),
          ),
    );
  } finally {
    kg.close();
  }
}

/** `sa kg-verify [--json]` */
export function kgVerifyCommand(c: Ctx): number {
  const kg = ClientKnowledgeGraph.open(c.books.path);
  try {
    const verification = kg.verify();
    print(c, verification, () =>
      verification.ok
        ? `OK: kg-authored chain verified (${verification.count} entries, head ${verification.headHash.slice(0, 12)})`
        : `FAILED: ${verification.errors.join('; ')}`,
    );
    return verification.ok ? 0 : 1;
  } finally {
    kg.close();
  }
}

/** `sa kg-rebuild [--json]` */
export function kgRebuildCommand(c: Ctx): number {
  const kg = ClientKnowledgeGraph.open(c.books.path);
  try {
    kg.syncFromBooks(c.books);
    const summary = kg.rebuildIndex();
    return print(
      c,
      summary,
      () =>
        `Rebuilt kg-index for ${summary.clientId}: ${summary.nodeCount} nodes, ${summary.edgeCount} edges, digest ${summary.contentDigest.slice(0, 12)}`,
    );
  } finally {
    kg.close();
  }
}

function firmDbPathForBooks(booksPath: string): string {
  return join(dirname(booksPath), 'kg-firm.sqlite');
}

/** `sa kg-promote <nodeId> --rationale "..." --as <actor> | --approve/--reject <proposalId> --reviewer <human>` */
export function kgPromoteCommand(c: Ctx): number {
  const firm = FirmKnowledgeStore.open(firmDbPathForBooks(c.books.path));
  try {
    const approveId = opt(c, 'approve');
    if (approveId !== undefined) {
      const reviewer = need(c, 'reviewer', '<human>');
      const res = firm.approveFirmPromotion(approveId, reviewer, opt(c, 'notes'));
      return print(c, res, () => `Approved ${res.proposal.proposalId} -> firm node ${res.firmNode.id}`);
    }
    const rejectId = opt(c, 'reject');
    if (rejectId !== undefined) {
      const reviewer = need(c, 'reviewer', '<human>');
      const notes = need(c, 'notes', '<reason>');
      const prop = firm.rejectFirmPromotion(rejectId, reviewer, notes);
      return print(c, prop, () => `Rejected ${prop.proposalId}: ${prop.decisionNotes ?? ''}`);
    }
    const nodeId = arg(c, 0, 'nodeId');
    const rationale = need(c, 'rationale', '<why reusable>');
    const actor = opt(c, 'as') ?? 'owner';
    const kg = ClientKnowledgeGraph.open(c.books.path);
    try {
      const prop = firm.proposeFirmPromotion({
        sourceStore: kg.authored,
        clientNodeId: nodeId,
        rationale,
        proposedBy: actor,
      });
      return print(c, prop, () => `Proposed ${prop.proposalId} (pending human review)`);
    } finally {
      kg.close();
    }
  } finally {
    firm.close();
  }
}
