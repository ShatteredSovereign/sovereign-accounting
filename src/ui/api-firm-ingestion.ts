/**
 * API router for Self-Hosted Firm Server (/api/firm-server/*) and Legacy Ingestion (/api/ingestion/*).
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  addFirmSeat,
  approvePreparedWork,
  loadFirmServerState,
  loginFirmSeat,
  logoutFirmSession,
  readFirmAuditEntries,
  recordPreparedWork,
  toPublicSeat,
  upgradeToFirmServer,
  verifyFirmAuditChain,
  verifyFirmSession,
  type FirmRole,
} from '../firm-server/index.ts';
import { addWorkpaperMount, loadStorageConfig, readIngestedIndex, runWholeFolderIngestion } from '../ingestion/index.ts';
import { handleFirmMfaApiRoute } from './api-firm-mfa.ts';
import { handleUpdatesFeedbackApiRoute } from './api-updates-feedback.ts';
import { readJsonBody, sendJson } from './security.ts';
import type { UiWorkspaceSession } from './workspace-state.ts';

const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_BAD_REQUEST = 400;
const HTTP_UNAUTHORIZED = 401;

function strField(data: Record<string, unknown>, key: string): string {
  const v = data[key];
  return typeof v === 'string' ? v : '';
}

function handleFirmStatus(session: UiWorkspaceSession, res: ServerResponse): void {
  const state = loadFirmServerState(session.dataDir);
  const activeSeat = session.activeFirmToken ? verifyFirmSession(session.dataDir, session.activeFirmToken) : null;
  sendJson(res, HTTP_OK, {
    mode: state.mode,
    authRequired: state.authRequired,
    firmName: state.firmName,
    activeSeat: activeSeat ? toPublicSeat(activeSeat) : null,
    seats: state.seats.map(toPublicSeat),
    auditChain: verifyFirmAuditChain(session.dataDir),
    recentAudit: readFirmAuditEntries(session.dataDir).slice(-20),
  });
}

async function handleFirmUpgrade(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  try {
    const result = upgradeToFirmServer(session.dataDir, {
      firmName: strField(parsed.data, 'firmName') || 'Sovereign Firm',
      adminUsername: strField(parsed.data, 'adminUsername'),
      adminDisplayName: strField(parsed.data, 'adminDisplayName') || strField(parsed.data, 'adminUsername'),
      adminPassword: strField(parsed.data, 'adminPassword'),
    });
    session.activeFirmToken = result.token;
    session.contextBus.update({
      activeSeatId: result.adminSeat.seatId,
      activeSeatName: result.adminSeat.displayName,
      activeSeatRole: result.adminSeat.role,
    });
    sendJson(res, HTTP_CREATED, { seat: result.adminSeat, mode: result.state.mode });
  } catch (err) {
    sendJson(res, HTTP_BAD_REQUEST, { error: (err as Error).message });
  }
}

async function handleFirmLogin(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  try {
    const totpOrRecovery = strField(parsed.data, 'totpCode') || strField(parsed.data, 'recoveryCode') || strField(parsed.data, 'secondFactor');
    const result = loginFirmSeat(session.dataDir, strField(parsed.data, 'username'), strField(parsed.data, 'password'), {
      totpCode: totpOrRecovery,
      recoveryCode: totpOrRecovery,
    });
    session.activeFirmToken = result.token;
    session.contextBus.update({
      activeSeatId: result.seat.seatId,
      activeSeatName: result.seat.displayName,
      activeSeatRole: result.seat.role,
    });
    sendJson(res, HTTP_OK, { seat: result.seat, expiresAt: result.expiresAt });
  } catch (err) {
    sendJson(res, HTTP_UNAUTHORIZED, { error: (err as Error).message });
  }
}

function handleFirmLogout(session: UiWorkspaceSession, res: ServerResponse): void {
  if (session.activeFirmToken !== null) {
    logoutFirmSession(session.dataDir, session.activeFirmToken);
    session.activeFirmToken = null;
  }
  session.contextBus.update({ activeSeatId: null, activeSeatName: 'Signed Out', activeSeatRole: 'read-only' });
  sendJson(res, HTTP_OK, { loggedOut: true });
}

async function handleAddSeat(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const actor = session.activeFirmToken ? verifyFirmSession(session.dataDir, session.activeFirmToken) : null;
  if (actor === null) { sendJson(res, HTTP_UNAUTHORIZED, { error: 'Sign in as a Partner to add seats' }); return; }
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  try {
    const seat = addFirmSeat(session.dataDir, {
      actorSeatId: actor.seatId,
      username: strField(parsed.data, 'username'),
      displayName: strField(parsed.data, 'displayName') || strField(parsed.data, 'username'),
      password: strField(parsed.data, 'password'),
      role: (strField(parsed.data, 'role') || 'preparer') as FirmRole,
    });
    sendJson(res, HTTP_CREATED, { seat });
  } catch (err) {
    sendJson(res, HTTP_BAD_REQUEST, { error: (err as Error).message });
  }
}

async function handlePrepareWork(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const actor = session.activeFirmToken ? verifyFirmSession(session.dataDir, session.activeFirmToken) : null;
  if (actor === null) { sendJson(res, HTTP_UNAUTHORIZED, { error: 'Authentication required' }); return; }
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  try {
    const item = recordPreparedWork(session.dataDir, {
      workId: strField(parsed.data, 'workId'),
      kind: strField(parsed.data, 'kind') === 'tax-return' ? 'tax-return' : 'period-lock',
      clientId: strField(parsed.data, 'clientId') || 'default',
      preparerSeatId: actor.seatId,
    });
    sendJson(res, HTTP_OK, { workItem: item });
  } catch (err) {
    sendJson(res, HTTP_BAD_REQUEST, { error: (err as Error).message });
  }
}

async function handleApproveWork(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const actor = session.activeFirmToken ? verifyFirmSession(session.dataDir, session.activeFirmToken) : null;
  if (actor === null) { sendJson(res, HTTP_UNAUTHORIZED, { error: 'Authentication required' }); return; }
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  try {
    const item = approvePreparedWork(session.dataDir, strField(parsed.data, 'workId'), actor.seatId);
    sendJson(res, HTTP_OK, { workItem: item });
  } catch (err) {
    sendJson(res, HTTP_BAD_REQUEST, { error: (err as Error).message });
  }
}

async function handleAddMount(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  try {
    const mount = addWorkpaperMount(session.dataDir, {
      label: strField(parsed.data, 'label'),
      rootPath: strField(parsed.data, 'rootPath'),
    });
    sendJson(res, HTTP_CREATED, { mount, storage: loadStorageConfig(session.dataDir) });
  } catch (err) {
    sendJson(res, HTTP_BAD_REQUEST, { error: (err as Error).message });
  }
}

async function handleRunIngestion(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  try {
    const summary = await runWholeFolderIngestion({
      dataDir: session.dataDir,
      sourceDir: strField(parsed.data, 'sourceDir'),
      defaultClient: session.contextBus.getState().activeCompanyName,
    });
    sendJson(res, HTTP_OK, { summary });
  } catch (err) {
    sendJson(res, HTTP_BAD_REQUEST, { error: (err as Error).message });
  }
}

type RouteFn = (session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse) => void | Promise<void>;

const FIRM_INGESTION_ROUTES: ReadonlyMap<string, RouteFn> = new Map<string, RouteFn>([
  ['GET /api/firm-server/status', (s, _q, r) => { handleFirmStatus(s, r); }],
  ['POST /api/firm-server/upgrade', handleFirmUpgrade],
  ['POST /api/firm-server/login', handleFirmLogin],
  ['POST /api/firm-server/logout', (s, _q, r) => { handleFirmLogout(s, r); }],
  ['POST /api/firm-server/seats', handleAddSeat],
  ['POST /api/firm-server/work/prepare', handlePrepareWork],
  ['POST /api/firm-server/work/approve', handleApproveWork],
  ['GET /api/ingestion/status', (s, _q, r) => { sendJson(r, HTTP_OK, { storage: loadStorageConfig(s.dataDir), indexedCount: readIngestedIndex(s.dataDir).length }); }],
  ['POST /api/ingestion/mounts', handleAddMount],
  ['POST /api/ingestion/run', handleRunIngestion],
]);

/** Handles Firm Server and Legacy Ingestion API routes. */
export async function handleFirmIngestionApiRoute(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
): Promise<boolean> {
  if (await handleFirmMfaApiRoute(session, req, res, pathname)) return true;
  if (await handleUpdatesFeedbackApiRoute(session, req, res, pathname)) return true;
  const key = `${(req.method ?? 'GET').toUpperCase()} ${pathname}`;
  const handler = FIRM_INGESTION_ROUTES.get(key);
  if (handler === undefined) return false;
  await handler(session, req, res);
  return true;
}
