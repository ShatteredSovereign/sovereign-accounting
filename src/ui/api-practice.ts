/**
 * HTTP API routes for Busy-Season Deadlines/Extensions, Missing Docs Queue,
 * and Portable Cryptographic E-Signature (Form 8879 & Engagement Letters).
 * Strictly returns SaError domain messages (never raw Error strings) and enforces fail-closed client ACLs.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { SaError } from '../core/errors.ts';
import { listPermittedIntakeClients, type IntakeClientDescriptor } from '../intake/tray.ts';
import {
  addMissingDocument,
  getPermittedEsignEnvelope,
  isEntityReturnType,
  isEsignDocumentKind,
  isEsignSignerRole,
  isReturnWorkflowStatus,
  listPermittedDeadlines,
  listPermittedEsignEnvelopes,
  markMissingDocumentReceived,
  signEsignPacket,
  updateDeadlineStatus,
  upsertClientDeadline,
  verifyEsignEnvelope,
} from '../practice/index.ts';
import { activeSeatFromSession } from './api-acl.ts';
import { readJsonBody, sendJson } from './security.ts';
import { handleClientDropApiRoute } from './api-client-drop.ts';
import { listWorkspaceClients, type UiWorkspaceSession } from './workspace-state.ts';

const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_BAD_REQUEST = 400;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const DEFAULT_TAX_YEAR = 2025;

function practiceStr(data: Record<string, unknown>, key: string, fallback = ''): string {
  const v = data[key];
  return typeof v === 'string' ? v.trim() : fallback;
}

function intField(data: Record<string, unknown>, key: string, fallback: number): number {
  const v = data[key];
  if (typeof v === 'number' && Number.isInteger(v)) return v;
  if (typeof v === 'string' && /^[0-9]+$/.test(v.trim())) return Number.parseInt(v.trim(), 10);
  return fallback;
}

function practiceSessionClients(session: UiWorkspaceSession): IntakeClientDescriptor[] {
  const activeId = session.contextBus.getState().activeCompanyId || 'default';
  const list = listWorkspaceClients(session.rootDir).map((c) => ({ clientId: c.client, name: c.name }));
  if (!list.some((c) => c.clientId === activeId)) {
    list.unshift({ clientId: activeId, name: `Current (${activeId})` });
  }
  return list;
}

function sendPracticeError(res: ServerResponse, err: unknown, fallbackMsg: string): void {
  if (err instanceof SaError) {
    const status = err.code === 'NOT_ALLOWED'
      ? HTTP_FORBIDDEN
      : err.code === 'NOT_FOUND'
        ? HTTP_NOT_FOUND
        : HTTP_BAD_REQUEST;
    sendJson(res, status, { error: err.message });
    return;
  }
  sendJson(res, HTTP_BAD_REQUEST, { error: fallbackMsg });
}

function handleGetDeadlines(session: UiWorkspaceSession, res: ServerResponse): void {
  const seat = activeSeatFromSession(session);
  const permittedClients = listPermittedIntakeClients(session.dataDir, seat, practiceSessionClients(session));
  const deadlines = listPermittedDeadlines(session.dataDir, seat);
  sendJson(res, HTTP_OK, { deadlines, permittedClients, seat: { seatId: seat.seatId, role: seat.role } });
}

async function handleUpsertDeadline(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const rawType = practiceStr(parsed.data, 'entityType', 'form_1040');
  if (!isEntityReturnType(rawType)) { sendJson(res, HTTP_BAD_REQUEST, { error: 'Unsupported entityType' }); return; }
  const activeId = session.contextBus.getState().activeCompanyId || 'default';
  const defaultYear = session.contextBus.getState().taxYear || DEFAULT_TAX_YEAR;
  try {
    const out = upsertClientDeadline({
      dataDir: session.dataDir,
      seat: activeSeatFromSession(session),
      clientId: practiceStr(parsed.data, 'clientId', activeId),
      ...(practiceStr(parsed.data, 'clientName') ? { clientName: practiceStr(parsed.data, 'clientName') } : {}),
      taxYear: intField(parsed.data, 'taxYear', defaultYear),
      entityType: rawType,
      stateCode: practiceStr(parsed.data, 'stateCode'),
      stateDueDate: practiceStr(parsed.data, 'stateDueDate') || null,
    });
    sendJson(res, HTTP_CREATED, { ok: true, deadline: out.deadline, auditEntry: out.auditEntry });
  } catch (err) {
    sendPracticeError(res, err, 'Failed to save deadline');
  }
}

function pickStringFields<K extends string>(data: Record<string, unknown>, keys: readonly K[]): Partial<Record<K, string>> {
  const out: Partial<Record<K, string>> = {};
  for (const key of keys) {
    const val = data[key];
    if (typeof val === 'string') out[key] = val;
  }
  return out;
}

async function handleUpdateDeadlineStatus(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const rawStatus = practiceStr(parsed.data, 'status');
  if (!isReturnWorkflowStatus(rawStatus)) { sendJson(res, HTTP_BAD_REQUEST, { error: 'Invalid status' }); return; }
  const optionalDates = pickStringFields(parsed.data, ['extensionFiledDate', 'extensionConfirmationRef', 'filedDate']);
  try {
    const out = updateDeadlineStatus({
      dataDir: session.dataDir,
      seat: activeSeatFromSession(session),
      deadlineId: practiceStr(parsed.data, 'deadlineId'),
      status: rawStatus,
      ...optionalDates,
    });
    sendJson(res, HTTP_OK, { ok: true, deadline: out.deadline, auditEntry: out.auditEntry });
  } catch (err) {
    sendPracticeError(res, err, 'Failed to update deadline status');
  }
}

async function handleAddMissingDoc(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  try {
    const out = addMissingDocument({
      dataDir: session.dataDir,
      seat: activeSeatFromSession(session),
      deadlineId: practiceStr(parsed.data, 'deadlineId'),
      item: practiceStr(parsed.data, 'item'),
      ...(practiceStr(parsed.data, 'requestedDate') ? { requestedDate: practiceStr(parsed.data, 'requestedDate') } : {}),
      notes: practiceStr(parsed.data, 'notes'),
    });
    sendJson(res, HTTP_CREATED, { ok: true, deadline: out.deadline, auditEntry: out.auditEntry });
  } catch (err) {
    sendPracticeError(res, err, 'Failed to add missing document');
  }
}

async function handleMarkMissingDoc(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  try {
    const out = markMissingDocumentReceived({
      dataDir: session.dataDir,
      seat: activeSeatFromSession(session),
      deadlineId: practiceStr(parsed.data, 'deadlineId'),
      docId: practiceStr(parsed.data, 'docId'),
      received: parsed.data['received'] === true,
      ...(typeof parsed.data['notes'] === 'string' ? { notes: parsed.data['notes'] } : {}),
    });
    sendJson(res, HTTP_OK, { ok: true, deadline: out.deadline, auditEntry: out.auditEntry });
  } catch (err) {
    sendPracticeError(res, err, 'Failed to update missing document');
  }
}

function handleGetEsign(session: UiWorkspaceSession, res: ServerResponse): void {
  const seat = activeSeatFromSession(session);
  const permittedClients = listPermittedIntakeClients(session.dataDir, seat, practiceSessionClients(session));
  const envelopes = listPermittedEsignEnvelopes(session.dataDir, seat);
  sendJson(res, HTTP_OK, { envelopes, permittedClients });
}

function parseSignPayload(session: UiWorkspaceSession, data: Record<string, unknown>, remoteIp: string) {
  const kind = practiceStr(data, 'documentKind', 'form_8879');
  const role = practiceStr(data, 'signerRole', 'taxpayer');
  if (!isEsignDocumentKind(kind) || !isEsignSignerRole(role)) return null;
  const ctx = session.contextBus.getState();
  return {
    dataDir: session.dataDir,
    seat: activeSeatFromSession(session),
    clientId: practiceStr(data, 'clientId', ctx.activeCompanyId || 'default'),
    taxYear: intField(data, 'taxYear', ctx.taxYear || DEFAULT_TAX_YEAR),
    documentKind: kind,
    documentTitle: practiceStr(data, 'documentTitle'),
    documentBody: typeof data['documentBody'] === 'string' ? data['documentBody'] : '',
    signerName: practiceStr(data, 'signerName'),
    signerRole: role,
    consentChecked: data['consentChecked'] === true,
    signerIp: remoteIp,
  };
}

async function handleSignEsign(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const payload = parseSignPayload(session, parsed.data, req.socket.remoteAddress ?? '127.0.0.1');
  if (!payload) { sendJson(res, HTTP_BAD_REQUEST, { error: 'Invalid documentKind or signerRole' }); return; }
  try {
    const out = signEsignPacket(payload);
    sendJson(res, HTTP_CREATED, { ok: true, envelope: out.envelope, auditEntry: out.auditEntry });
  } catch (err) {
    sendPracticeError(res, err, 'Failed to sign document');
  }
}

async function handleVerifyEsign(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  try {
    const env = getPermittedEsignEnvelope(session.dataDir, activeSeatFromSession(session), practiceStr(parsed.data, 'envelopeId'));
    const verification = verifyEsignEnvelope(env);
    sendJson(res, HTTP_OK, { ok: verification.ok, verification });
  } catch (err) {
    sendPracticeError(res, err, 'Failed to verify envelope');
  }
}

type PracticeHandler = (session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse) => Promise<void> | void;

const PRACTICE_HANDLERS: ReadonlyMap<string, PracticeHandler> = new Map([
  ['GET /api/practice/deadlines', (s, _q, r) => { handleGetDeadlines(s, r); }],
  ['POST /api/practice/deadlines', handleUpsertDeadline],
  ['POST /api/practice/deadlines/status', handleUpdateDeadlineStatus],
  ['POST /api/practice/deadlines/missing-doc', handleAddMissingDoc],
  ['POST /api/practice/deadlines/missing-doc/receive', handleMarkMissingDoc],
  ['GET /api/practice/esign', (s, _q, r) => { handleGetEsign(s, r); }],
  ['POST /api/practice/esign/sign', handleSignEsign],
  ['POST /api/practice/esign/verify', handleVerifyEsign],
]);

/** Dispatches Busy-Season Deadlines, Portable E-Sign, and Client Drop API routes. Returns true when handled. */
export async function handlePracticeApiRoute(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
): Promise<boolean> {
  const handler = PRACTICE_HANDLERS.get(`${(req.method ?? 'GET').toUpperCase()} ${pathname}`);
  if (handler) {
    await handler(session, req, res);
    return true;
  }
  return handleClientDropApiRoute(session, req, res, pathname);
}
