/**
 * Live JSON API routes for Per-Client Knowledge Graph & Firm Promotion inside `sa ui`:
 * - GET  /api/kg/search?q=...&limit=...&nodeTypes=...
 * - GET  /api/kg/neighbors?nodeId=...&maxHops=...&edgeTypes=...
 * - GET  /api/kg/verify
 * - POST /api/kg/promote
 * - POST /api/kg/promote/decide
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { Books, SaError } from '../core/index.ts';
import {
  FirmKnowledgeStore,
  KG_EDGE_TYPES,
  KG_NODE_TYPES,
  ClientKnowledgeGraph,
  type KgEdgeType,
  type KgNodeType,
} from '../kg/index.ts';
import { readJsonBody, sendJson } from './security.ts';
import type { UiWorkspaceSession } from './workspace-state.ts';

const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_BAD_REQUEST = 400;

function strField(data: Record<string, unknown>, key: string, fallback = ''): string {
  const val = data[key];
  return typeof val === 'string' ? val.trim() : fallback;
}

function parseOptionalIntParam(raw: string | null): number | undefined {
  if (raw === null || raw.trim() === '') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && Number.isInteger(n) ? n : undefined;
}

function parseCsvEnum(raw: string | null, allowed: ReadonlySet<string>): string[] | undefined {
  if (raw === null || raw.trim() === '') return undefined;
  const items = raw.split(',').map((s) => s.trim()).filter((s) => s !== '' && allowed.has(s));
  return items.length > 0 ? items : undefined;
}

function sendError(res: ServerResponse, err: unknown): void {
  const msg = err instanceof SaError || err instanceof Error ? err.message : 'KG request failed';
  sendJson(res, HTTP_BAD_REQUEST, { error: msg });
}

function firmStorePath(session: UiWorkspaceSession): string {
  return join(session.rootDir, 'kg-firm.sqlite');
}

function handleKgSearch(session: UiWorkspaceSession, searchParams: URLSearchParams, res: ServerResponse): void {
  if (session.activeBooksPath === null) {
    sendJson(res, HTTP_OK, { clientId: null, query: '', hits: [] });
    return;
  }
  const q = (searchParams.get('q') ?? '').trim();
  const limit = parseOptionalIntParam(searchParams.get('limit'));
  const nodeTypes = parseCsvEnum(searchParams.get('nodeTypes'), KG_NODE_TYPES) as KgNodeType[] | undefined;
  const books = Books.open(session.activeBooksPath);
  const kg = ClientKnowledgeGraph.open(session.activeBooksPath);
  try {
    kg.syncFromBooks(books);
    const hits = kg.search(q, {
      ...(limit !== undefined ? { limit } : {}),
      ...(nodeTypes !== undefined ? { nodeTypes } : {}),
    });
    sendJson(res, HTTP_OK, { clientId: kg.clientId, query: q, hits });
  } catch (err) {
    sendError(res, err);
  } finally {
    kg.close();
    books.close();
  }
}

function parseNeighborOpts(searchParams: URLSearchParams): {
  readonly maxHops?: number;
  readonly limit?: number;
  readonly edgeTypes?: readonly KgEdgeType[];
} {
  const maxHops = parseOptionalIntParam(searchParams.get('maxHops'));
  const limit = parseOptionalIntParam(searchParams.get('limit'));
  const edgeTypes = parseCsvEnum(searchParams.get('edgeTypes'), KG_EDGE_TYPES) as KgEdgeType[] | undefined;
  return {
    ...(maxHops !== undefined ? { maxHops } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(edgeTypes !== undefined ? { edgeTypes } : {}),
  };
}

function handleKgNeighbors(session: UiWorkspaceSession, searchParams: URLSearchParams, res: ServerResponse): void {
  if (session.activeBooksPath === null) {
    sendJson(res, HTTP_BAD_REQUEST, { error: 'No active books loaded' });
    return;
  }
  const nodeId = (searchParams.get('nodeId') ?? '').trim();
  const books = Books.open(session.activeBooksPath);
  const kg = ClientKnowledgeGraph.open(session.activeBooksPath);
  try {
    kg.syncFromBooks(books);
    sendJson(res, HTTP_OK, kg.getNeighbors(nodeId, parseNeighborOpts(searchParams)));
  } catch (err) {
    sendError(res, err);
  } finally {
    kg.close();
    books.close();
  }
}

function handleKgVerify(session: UiWorkspaceSession, res: ServerResponse): void {
  if (session.activeBooksPath === null) {
    sendJson(res, HTTP_BAD_REQUEST, { error: 'No active books loaded' });
    return;
  }
  const kg = ClientKnowledgeGraph.open(session.activeBooksPath);
  const firm = FirmKnowledgeStore.open(firmStorePath(session));
  try {
    sendJson(res, HTTP_OK, {
      client: kg.verify(),
      firm: firm.verifyFirmChain(),
      pendingProposals: firm.listProposals('pending'),
    });
  } catch (err) {
    sendError(res, err);
  } finally {
    firm.close();
    kg.close();
  }
}

async function handleKgPromote(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (session.activeBooksPath === null) {
    sendJson(res, HTTP_BAD_REQUEST, { error: 'No active books loaded' });
    return;
  }
  const parsed = await readJsonBody(req);
  if (!parsed.ok) {
    sendJson(res, parsed.status, { error: parsed.error });
    return;
  }
  const clientNodeId = strField(parsed.data, 'clientNodeId');
  const rationale = strField(parsed.data, 'rationale');
  const proposedBy = strField(parsed.data, 'proposedBy', 'owner');
  const sanitizedTitle = strField(parsed.data, 'sanitizedTitle');
  const sanitizedBody = strField(parsed.data, 'sanitizedBody');
  const kg = ClientKnowledgeGraph.open(session.activeBooksPath);
  const firm = FirmKnowledgeStore.open(firmStorePath(session));
  try {
    const proposal = firm.proposeFirmPromotion({
      sourceStore: kg.authored,
      clientNodeId,
      rationale,
      proposedBy,
      ...(sanitizedTitle !== '' ? { sanitizedTitle } : {}),
      ...(sanitizedBody !== '' ? { sanitizedBody } : {}),
    });
    sendJson(res, HTTP_CREATED, { proposal });
  } catch (err) {
    sendError(res, err);
  } finally {
    firm.close();
    kg.close();
  }
}

async function handleKgPromoteDecide(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) {
    sendJson(res, parsed.status, { error: parsed.error });
    return;
  }
  const proposalId = strField(parsed.data, 'proposalId');
  const decision = strField(parsed.data, 'decision');
  const reviewer = strField(parsed.data, 'reviewer');
  const notes = strField(parsed.data, 'notes');
  const firm = FirmKnowledgeStore.open(firmStorePath(session));
  try {
    if (decision === 'approve') {
      const result = firm.approveFirmPromotion(proposalId, reviewer, notes || 'Approved via UI');
      sendJson(res, HTTP_OK, result);
      return;
    }
    if (decision === 'reject') {
      const proposal = firm.rejectFirmPromotion(proposalId, reviewer, notes || 'Rejected via UI');
      sendJson(res, HTTP_OK, { proposal });
      return;
    }
    sendJson(res, HTTP_BAD_REQUEST, { error: 'decision must be "approve" or "reject"' });
  } catch (err) {
    sendError(res, err);
  } finally {
    firm.close();
  }
}

/** Handles `/api/kg/*` Knowledge Graph API routes. Returns true when handled. */
export async function handleKgApiRoute(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  ctx: { readonly pathname: string; readonly searchParams: URLSearchParams },
): Promise<boolean> {
  const key = `${(req.method ?? 'GET').toUpperCase()} ${ctx.pathname}`;
  if (key === 'GET /api/kg/search') { handleKgSearch(session, ctx.searchParams, res); return true; }
  if (key === 'GET /api/kg/neighbors') { handleKgNeighbors(session, ctx.searchParams, res); return true; }
  if (key === 'GET /api/kg/verify') { handleKgVerify(session, res); return true; }
  if (key === 'POST /api/kg/promote') { await handleKgPromote(session, req, res); return true; }
  if (key === 'POST /api/kg/promote/decide') { await handleKgPromoteDecide(session, req, res); return true; }
  return false;
}
