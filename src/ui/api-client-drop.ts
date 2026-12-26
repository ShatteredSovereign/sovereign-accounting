/**
 * HTTP API routes for Encrypted Client Document Drop tokens and submissions.
 * Strictly returns SaError domain messages (never raw Error strings) and enforces fail-closed ACLs.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { SaError } from '../core/errors.ts';
import {
  createClientDropToken,
  listPermittedDropTokens,
  revokeClientDropToken,
  submitClientDrop,
} from '../intake/client-drop.ts';
import { listPermittedIntakeClients } from '../intake/tray.ts';
import { activeSeatFromSession } from './api-acl.ts';
import { readJsonBody, sendJson } from './security.ts';
import { listWorkspaceClients, type UiWorkspaceSession } from './workspace-state.ts';

const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_BAD_REQUEST = 400;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const DEFAULT_DROP_TTL_HOURS = 72;

function fieldStr(data: Record<string, unknown>, key: string, fallback = ''): string {
  const v = data[key];
  return typeof v === 'string' ? v.trim() : fallback;
}

function fieldNum(data: Record<string, unknown>, key: string, fallback: number): number {
  const v = data[key];
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v.trim());
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

function mapDropErrStatus(err: SaError): number {
  if (err.code === 'NOT_ALLOWED') return HTTP_FORBIDDEN;
  return err.code === 'NOT_FOUND' ? HTTP_NOT_FOUND : HTTP_BAD_REQUEST;
}

function replyDropErr(res: ServerResponse, err: unknown, fallback: string): void {
  if (err instanceof SaError) {
    sendJson(res, mapDropErrStatus(err), { error: err.message });
    return;
  }
  sendJson(res, HTTP_BAD_REQUEST, { error: fallback });
}

function handleGetTokens(session: UiWorkspaceSession, res: ServerResponse): void {
  const seat = activeSeatFromSession(session);
  const activeId = session.contextBus.getState().activeCompanyId || 'default';
  const discovered = listWorkspaceClients(session.rootDir).map((c) => ({ clientId: c.client, name: c.name }));
  const all = discovered.some((c) => c.clientId === activeId)
    ? discovered
    : [{ clientId: activeId, name: `Current (${activeId})` }, ...discovered];
  sendJson(res, HTTP_OK, {
    tokens: listPermittedDropTokens(session.dataDir, seat),
    permittedClients: listPermittedIntakeClients(session.dataDir, seat, all),
  });
}

async function handleCreateToken(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const activeId = session.contextBus.getState().activeCompanyId || 'default';
  try {
    const out = createClientDropToken({
      dataDir: session.dataDir,
      seat: activeSeatFromSession(session),
      clientId: fieldStr(parsed.data, 'clientId', activeId),
      label: fieldStr(parsed.data, 'label', 'Client Document Drop'),
      expiresInHours: fieldNum(parsed.data, 'expiresInHours', DEFAULT_DROP_TTL_HOURS),
      maxUses: Math.trunc(fieldNum(parsed.data, 'maxUses', 1)),
    });
    sendJson(res, HTTP_CREATED, { ok: true, tokenRecord: out.tokenRecord, rawToken: out.rawToken, auditEntry: out.auditEntry });
  } catch (err) {
    replyDropErr(res, err, 'Failed to issue drop token');
  }
}

async function handleRevokeToken(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  try {
    const out = revokeClientDropToken({
      dataDir: session.dataDir,
      seat: activeSeatFromSession(session),
      tokenId: fieldStr(parsed.data, 'tokenId'),
    });
    sendJson(res, HTTP_OK, { ok: true, tokenRecord: out.tokenRecord, auditEntry: out.auditEntry });
  } catch (err) {
    replyDropErr(res, err, 'Failed to revoke drop token');
  }
}

async function handleSubmitDrop(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  try {
    const out = submitClientDrop({
      dataDir: session.dataDir,
      rawToken: fieldStr(parsed.data, 'rawToken'),
      filename: fieldStr(parsed.data, 'filename'),
      mimeType: fieldStr(parsed.data, 'mimeType', 'text/plain'),
      contentText: typeof parsed.data['contentText'] === 'string' ? parsed.data['contentText'] : '',
      note: fieldStr(parsed.data, 'note'),
    });
    sendJson(res, HTTP_CREATED, { ok: true, drop: out.drop, intakeItem: out.intakeItem, auditEntry: out.auditEntry });
  } catch (err) {
    replyDropErr(res, err, 'Client document drop failed');
  }
}

type DropHandler = (session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse) => Promise<void> | void;

const DROP_HANDLERS: ReadonlyMap<string, DropHandler> = new Map([
  ['GET /api/intake/client-drop/tokens', (s, _q, r) => { handleGetTokens(s, r); }],
  ['POST /api/intake/client-drop/token', handleCreateToken],
  ['POST /api/intake/client-drop/revoke', handleRevokeToken],
  ['POST /api/intake/client-drop/submit', handleSubmitDrop],
]);

/** Dispatches Encrypted Client Document Drop API routes. Returns true when handled. */
export async function handleClientDropApiRoute(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
): Promise<boolean> {
  const handler = DROP_HANDLERS.get(`${(req.method ?? 'GET').toUpperCase()} ${pathname}`);
  if (!handler) return false;
  await handler(session, req, res);
  return true;
}
