/**
 * Client-Level ACLs, Inline Owner Permission Drawer, 1-Click Access Requests & Snooping Audit API routes.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  createAccessRequest,
  decideAccessRequest,
  detectSnoopingAlerts,
  isAccessGrantScope,
  isClientAccessTier,
  loadClientAclState,
  readClientAccessAudit,
  revokeAccessGrant,
  setClientAclPolicy,
  verifyClientAccessAuditChain,
} from '../acl/index.ts';
import { SaError } from '../core/errors.ts';
import type { FirmSeat } from '../firm-server/types.ts';
import { readJsonBody, sendJson } from './security.ts';
import { listWorkspaceClients, type UiWorkspaceSession } from './workspace-state.ts';

const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_BAD_REQUEST = 400;
const HTTP_FORBIDDEN = 403;

function str(data: Record<string, unknown>, key: string, fallback = ''): string {
  const v = data[key];
  return typeof v === 'string' ? v.trim() : fallback;
}

/** Builds a FirmSeat view from the active UI session context bus. */
export function activeSeatFromSession(session: UiWorkspaceSession): FirmSeat {
  const ctx = session.contextBus.getState();
  return {
    seatId: ctx.activeSeatId || 'owner',
    username: ctx.activeSeatName || 'owner',
    displayName: ctx.activeSeatName || 'Owner',
    role: ctx.activeSeatRole === 'owner' ? 'partner' : ctx.activeSeatRole,
    passwordSalt: '',
    passwordHash: '',
    allowedClientIds: '*',
    allowedModules: '*',
    active: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

function handleGetAclState(session: UiWorkspaceSession, res: ServerResponse): void {
  const state = loadClientAclState(session.dataDir);
  const entries = readClientAccessAudit(session.dataDir);
  const chain = verifyClientAccessAuditChain(session.dataDir);
  const alerts = detectSnoopingAlerts(entries, state);
  const clients = listWorkspaceClients(session.rootDir).map((c) => ({ clientId: c.client, name: c.name }));
  sendJson(res, HTTP_OK, { state, chain, alerts, recentAudit: entries.slice(-20), clients });
}

async function handlePostAclPolicy(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const seat = activeSeatFromSession(session);
  if (seat.role !== 'partner') { sendJson(res, HTTP_FORBIDDEN, { error: 'Partner role required' }); return; }
  const clientId = str(parsed.data, 'clientId');
  const tier = str(parsed.data, 'tier');
  if (!clientId || !isClientAccessTier(tier)) {
    sendJson(res, HTTP_BAD_REQUEST, { error: 'Valid clientId and tier required' });
    return;
  }
  const rawAssigned = Array.isArray(parsed.data['assignedSeatIds']) ? parsed.data['assignedSeatIds'] : [];
  const assignedSeatIds = rawAssigned.filter((x): x is string => typeof x === 'string' && x.trim().length > 0);
  const state = setClientAclPolicy(session.dataDir, { clientId, tier, assignedSeatIds, actorSeatId: seat.seatId });
  sendJson(res, HTTP_OK, { ok: true, state });
}

async function handlePostAclRequest(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const seat = activeSeatFromSession(session);
  const clientId = str(parsed.data, 'clientId');
  const reason = str(parsed.data, 'reason');
  if (!clientId || !reason) { sendJson(res, HTTP_BAD_REQUEST, { error: 'clientId and reason are required' }); return; }
  const out = createAccessRequest(session.dataDir, {
    seatId: str(parsed.data, 'seatId', seat.seatId),
    seatName: str(parsed.data, 'seatName', seat.displayName),
    clientId,
    reason,
  });
  sendJson(res, HTTP_CREATED, { ok: true, request: out.request });
}

function parseDecisionPayload(data: Record<string, unknown>): { readonly requestId: string; readonly decision: 'approve' | 'deny'; readonly scope: ReturnType<typeof isAccessGrantScope> extends true ? never : 'session' | '24h' | 'client' | 'permanent' } | null {
  const requestId = str(data, 'requestId');
  const decision = str(data, 'decision');
  const scope = str(data, 'scope', 'session');
  if (!requestId || (decision !== 'approve' && decision !== 'deny') || !isAccessGrantScope(scope)) return null;
  return { requestId, decision, scope };
}

async function handlePostAclDecide(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const body = parseDecisionPayload(parsed.data);
  if (!body) { sendJson(res, HTTP_BAD_REQUEST, { error: 'Valid requestId, decision, and scope are required' }); return; }
  const seat = activeSeatFromSession(session);
  try {
    const out = decideAccessRequest(session.dataDir, { ...body, actorSeatId: seat.seatId, actorRole: seat.role });
    sendJson(res, HTTP_OK, { ok: true, request: out.request, grant: out.grant ?? null });
  } catch (err) {
    sendJson(res, HTTP_BAD_REQUEST, { error: err instanceof SaError ? err.message : 'ACL operation failed' });
  }
}

async function handlePostAclRevoke(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const seat = activeSeatFromSession(session);
  const grantId = str(parsed.data, 'grantId');
  if (!grantId) { sendJson(res, HTTP_BAD_REQUEST, { error: 'grantId is required' }); return; }
  try {
    const state = revokeAccessGrant(session.dataDir, { grantId, actorSeatId: seat.seatId, actorRole: seat.role });
    sendJson(res, HTTP_OK, { ok: true, state });
  } catch (err) {
    sendJson(res, HTTP_BAD_REQUEST, { error: err instanceof SaError ? err.message : 'ACL operation failed' });
  }
}

const ACL_HANDLERS: ReadonlyMap<
  string,
  (session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse) => Promise<void> | void
> = new Map([
  ['GET /api/acl/state', (s, _q, r) => { handleGetAclState(s, r); }],
  ['POST /api/acl/policy', (s, q, r) => handlePostAclPolicy(s, q, r)],
  ['POST /api/acl/request', (s, q, r) => handlePostAclRequest(s, q, r)],
  ['POST /api/acl/decide', (s, q, r) => handlePostAclDecide(s, q, r)],
  ['POST /api/acl/revoke', (s, q, r) => handlePostAclRevoke(s, q, r)],
]);

/** Dispatches Client ACL API routes. Returns true when handled. */
export async function handleAclApiRoute(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
): Promise<boolean> {
  const handler = ACL_HANDLERS.get(`${(req.method ?? 'GET').toUpperCase()} ${pathname}`);
  if (!handler) return false;
  await handler(session, req, res);
  return true;
}
