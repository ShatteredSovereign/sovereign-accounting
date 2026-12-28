/**
 * HTTP API routes for ACL-Gated Global Intake Tray & Drag-and-Drop Chat Filing.
 * Strictly returns SaError domain messages (never raw Error strings) and enforces fail-closed client ACLs.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { SaError } from '../core/errors.ts';
import {
  fileIntakeDocument,
  isIntakeFilingSource,
  listPermittedIntakeClients,
  listPermittedIntakeItems,
  type IntakeClientDescriptor,
  type IntakeFilingSource,
} from '../intake/tray.ts';
import { activeSeatFromSession } from './api-acl.ts';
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

function allClientsForSession(session: UiWorkspaceSession): IntakeClientDescriptor[] {
  const activeId = session.contextBus.getState().activeCompanyId || 'default';
  const discovered = listWorkspaceClients(session.rootDir).map((c) => ({
    clientId: c.client,
    name: c.name,
  }));
  if (!discovered.some((c) => c.clientId === activeId)) {
    discovered.unshift({ clientId: activeId, name: `Current (${activeId})` });
  }
  return discovered;
}

function handleGetIntakeTray(session: UiWorkspaceSession, res: ServerResponse): void {
  const seat = activeSeatFromSession(session);
  const activeClientId = session.contextBus.getState().activeCompanyId || 'default';
  const permittedClients = listPermittedIntakeClients(session.dataDir, seat, allClientsForSession(session));
  const items = listPermittedIntakeItems(session.dataDir, seat);
  sendJson(res, HTTP_OK, {
    activeClientId,
    permittedClients,
    items,
    seat: { seatId: seat.seatId, role: seat.role },
  });
}

function parseIntakeBody(
  session: UiWorkspaceSession,
  data: Record<string, unknown>,
): {
  readonly targetClientId: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly contentText: string;
  readonly contentBase64: string;
  readonly note: string;
  readonly source: IntakeFilingSource;
} | null {
  const filename = str(data, 'filename');
  if (!filename) return null;
  const activeClientId = session.contextBus.getState().activeCompanyId || 'default';
  const rawSource = str(data, 'source', 'tray_drop');
  return {
    targetClientId: str(data, 'targetClientId', activeClientId),
    filename,
    mimeType: str(data, 'mimeType', 'application/octet-stream'),
    contentText: typeof data['contentText'] === 'string' ? data['contentText'] : '',
    contentBase64: typeof data['contentBase64'] === 'string' ? data['contentBase64'] : '',
    note: str(data, 'note'),
    source: isIntakeFilingSource(rawSource) ? rawSource : 'tray_drop',
  };
}

function sendIntakeError(res: ServerResponse, err: unknown): void {
  if (err instanceof SaError) {
    const status = err.code === 'NOT_ALLOWED' ? HTTP_FORBIDDEN : HTTP_BAD_REQUEST;
    sendJson(res, status, { error: err.message });
    return;
  }
  sendJson(res, HTTP_BAD_REQUEST, { error: 'Intake filing failed' });
}

async function handlePostIntakeFile(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const payload = parseIntakeBody(session, parsed.data);
  if (!payload) { sendJson(res, HTTP_BAD_REQUEST, { error: 'filename is required' }); return; }
  try {
    const out = fileIntakeDocument({
      dataDir: session.dataDir,
      seat: activeSeatFromSession(session),
      ...payload,
    });
    sendJson(res, HTTP_CREATED, { ok: true, item: out.item, auditEntry: out.auditEntry });
  } catch (err) {
    sendIntakeError(res, err);
  }
}

/** Dispatches Global Intake Tray & Chat Filing API routes. Returns true when handled. */
export async function handleIntakeTrayApiRoute(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
): Promise<boolean> {
  const key = `${(req.method ?? 'GET').toUpperCase()} ${pathname}`;
  if (key === 'GET /api/intake/tray') {
    handleGetIntakeTray(session, res);
    return true;
  }
  if (key === 'POST /api/intake/file') {
    await handlePostIntakeFile(session, req, res);
    return true;
  }
  return false;
}
