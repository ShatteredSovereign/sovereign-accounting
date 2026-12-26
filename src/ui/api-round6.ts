/**
 * Round 6 HTTP API routes for Multi-Monitor Workspace, 3-Layer Customization,
 * ACL-filtered Ctrl+K Command Palette, One-Click Engagement Binder Export, and Client ACL delegation.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { appendClientAccessAudit, canSeatViewClient, loadClientAclState } from '../acl/index.ts';
import { exportEngagementBinder, isBinderPresetId, listBinderPresets } from '../binder/index.ts';
import { Books } from '../core/books.ts';
import { SaError } from '../core/errors.ts';
import {
  isAccountingBasis,
  isWindowSyncMode,
  isWorkspaceViewKind,
  loadWorkspaceState,
  resolveWorkspaceConfig,
  saveCustomReport,
  saveMemorizedGroup,
  saveWorkspaceLayout,
  searchCommandPalette,
  upsertAccountantProfile,
  upsertClientOverride,
  type SavedCustomReport,
  type WorkspaceViewKind,
} from '../workspace/index.ts';
import { activeSeatFromSession, handleAclApiRoute } from './api-acl.ts';
import { handleIntakeTrayApiRoute } from './api-intake-tray.ts';
import { handlePracticeApiRoute } from './api-practice.ts';
import { readJsonBody, sendJson } from './security.ts';
import { listWorkspaceClients, type UiWorkspaceSession } from './workspace-state.ts';

const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_BAD_REQUEST = 400;
const HTTP_FORBIDDEN = 403;
const ID_RADIX = 36;

function str(data: Record<string, unknown>, key: string, fallback = ''): string {
  const v = data[key];
  return typeof v === 'string' ? v.trim() : fallback;
}

function activeClientIdOf(session: UiWorkspaceSession): string {
  return session.contextBus.getState().activeCompanyId || 'default';
}

function handleGetWorkspaceConfig(
  session: UiWorkspaceSession,
  searchParams: URLSearchParams,
  res: ServerResponse,
): void {
  const seatId = searchParams.get('seatId')?.trim() || activeSeatFromSession(session).seatId;
  const clientId = searchParams.get('clientId')?.trim() || activeClientIdOf(session);
  const resolved = resolveWorkspaceConfig(loadWorkspaceState(session.dataDir), seatId, clientId);
  sendJson(res, HTTP_OK, { resolved, presets: listBinderPresets() });
}

async function handlePostProfile(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const seatId = str(parsed.data, 'seatId', activeSeatFromSession(session).seatId);
  const defaultMode = str(parsed.data, 'defaultMode', 'follow');
  if (!isWindowSyncMode(defaultMode)) { sendJson(res, HTTP_BAD_REQUEST, { error: 'Invalid defaultMode' }); return; }
  const rawFavs = Array.isArray(parsed.data['favoriteViews']) ? parsed.data['favoriteViews'] : ['gl', 'trial-balance', 'balance-sheet', 'pnl'];
  const favoriteViews = rawFavs.filter((v): v is WorkspaceViewKind => isWorkspaceViewKind(v));
  const state = upsertAccountantProfile(session.dataDir, {
    seatId,
    defaultMode,
    favoriteViews,
    layouts: [],
    updatedAt: new Date().toISOString(),
  });
  sendJson(res, HTTP_OK, { ok: true, resolved: resolveWorkspaceConfig(state, seatId, 'default') });
}

async function handlePostClientOverride(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const rawBasis = str(parsed.data, 'basis');
  if (rawBasis && !isAccountingBasis(rawBasis)) { sendJson(res, HTTP_BAD_REQUEST, { error: 'Invalid basis' }); return; }
  const clientId = str(parsed.data, 'clientId', activeClientIdOf(session));
  const binderPreset = str(parsed.data, 'binderPreset');
  const existing = loadWorkspaceState(session.dataDir).clientOverrides.find((o) => o.clientId === clientId);
  const override = {
    clientId,
    customReports: existing?.customReports ?? [],
    memorizedGroups: existing?.memorizedGroups ?? [],
    updatedAt: new Date().toISOString(),
    ...(isAccountingBasis(rawBasis) ? { basis: rawBasis } : {}),
    ...(binderPreset ? { binderPreset } : {}),
  };
  const state = upsertClientOverride(session.dataDir, override);
  sendJson(res, HTTP_OK, { ok: true, resolved: resolveWorkspaceConfig(state, activeSeatFromSession(session).seatId, clientId) });
}

function buildCustomReportFromBody(data: Record<string, unknown>, defaultClientId: string): SavedCustomReport | null {
  const name = str(data, 'name');
  const view = str(data, 'view', 'reports');
  const basis = str(data, 'basis', 'accrual');
  if (!name || !isWorkspaceViewKind(view) || !isAccountingBasis(basis)) return null;
  const scope = str(data, 'scope', 'client') === 'firm' ? 'firm' : 'client';
  const clientId = str(data, 'clientId', defaultClientId);
  const filter = str(data, 'accountFilter');
  return {
    reportId: str(data, 'reportId') || `crep-${Date.now().toString(ID_RADIX)}`,
    name,
    view,
    scope,
    basis,
    comparativePriorPeriod: data['comparativePriorPeriod'] === true,
    createdAt: new Date().toISOString(),
    ...(scope === 'client' ? { clientId } : {}),
    ...(filter ? { accountFilter: filter } : {}),
  };
}

async function handlePostCustomReport(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const clientId = activeClientIdOf(session);
  const report = buildCustomReportFromBody(parsed.data, clientId);
  if (!report) { sendJson(res, HTTP_BAD_REQUEST, { error: 'Valid name, view, and basis are required' }); return; }
  const state = saveCustomReport(session.dataDir, report);
  sendJson(res, HTTP_CREATED, { ok: true, report, resolved: resolveWorkspaceConfig(state, activeSeatFromSession(session).seatId, report.clientId ?? clientId) });
}

async function handlePostMemorizedGroup(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const name = str(parsed.data, 'name');
  if (!name) { sendJson(res, HTTP_BAD_REQUEST, { error: 'name is required' }); return; }
  const scope = str(parsed.data, 'scope', 'firm') === 'client' ? 'client' : 'firm';
  const clientId = str(parsed.data, 'clientId', activeClientIdOf(session));
  const rawIds = Array.isArray(parsed.data['reportIds']) ? parsed.data['reportIds'] : [];
  const reportIds = rawIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0);
  const state = saveMemorizedGroup(session.dataDir, {
    groupId: str(parsed.data, 'groupId') || `grp-${Date.now().toString(ID_RADIX)}`,
    name,
    scope,
    ...(scope === 'client' ? { clientId } : {}),
    reportIds,
    createdAt: new Date().toISOString(),
  });
  sendJson(res, HTTP_CREATED, { ok: true, resolved: resolveWorkspaceConfig(state, activeSeatFromSession(session).seatId, clientId) });
}

async function handlePostLayout(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const name = str(parsed.data, 'name');
  if (!name) { sendJson(res, HTTP_BAD_REQUEST, { error: 'name is required' }); return; }
  const seatId = parsed.data['firmWide'] === true ? null : activeSeatFromSession(session).seatId;
  const state = saveWorkspaceLayout(session.dataDir, seatId, {
    layoutId: str(parsed.data, 'layoutId') || `lay-${Date.now().toString(ID_RADIX)}`,
    name,
    description: str(parsed.data, 'description', 'Saved multi-monitor workspace layout'),
    windows: [
      { windowId: 'win-gl', view: 'gl', mode: 'follow', title: 'General Ledger' },
      { windowId: 'win-bs', view: 'balance-sheet', mode: 'pin', title: 'Balance Sheet' },
    ],
    createdAt: new Date().toISOString(),
  });
  sendJson(res, HTTP_CREATED, { ok: true, resolved: resolveWorkspaceConfig(state, activeSeatFromSession(session).seatId, 'default') });
}

function handlePaletteSearch(session: UiWorkspaceSession, searchParams: URLSearchParams, res: ServerResponse): void {
  const query = searchParams.get('q') ?? '';
  const seat = activeSeatFromSession(session);
  const aclState = loadClientAclState(session.dataDir);
  const resolved = resolveWorkspaceConfig(loadWorkspaceState(session.dataDir), seat.seatId, activeClientIdOf(session));
  const clients = listWorkspaceClients(session.rootDir).map((c) => ({ clientId: c.client, name: c.name }));
  let accounts: { code: string; name: string; accountClass: string }[] = [];
  if (session.activeBooksPath !== null) {
    const books = Books.open(session.activeBooksPath);
    try {
      accounts = books.accounts().map((a) => ({ code: a.number, name: a.name, accountClass: a.class }));
    } finally {
      books.close();
    }
  }
  const items = searchCommandPalette({
    query,
    clients,
    accounts,
    customReports: resolved.customReports,
    canViewClient: (cid) => canSeatViewClient(aclState, seat, cid).allowed,
  });
  sendJson(res, HTTP_OK, { query, items });
}

async function handleBinderExport(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (session.activeBooksPath === null) { sendJson(res, HTTP_BAD_REQUEST, { error: 'No active books loaded' }); return; }
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const seat = activeSeatFromSession(session);
  const clientId = str(parsed.data, 'clientId', activeClientIdOf(session));
  const decision = canSeatViewClient(loadClientAclState(session.dataDir), seat, clientId);
  if (!decision.allowed) {
    appendClientAccessAudit(session.dataDir, { seatId: seat.seatId, clientId, action: 'denied', detail: decision.reason });
    sendJson(res, HTTP_FORBIDDEN, { error: decision.reason });
    return;
  }
  const rawPreset = str(parsed.data, 'preset', 'monthly_close');
  if (!isBinderPresetId(rawPreset)) { sendJson(res, HTTP_BAD_REQUEST, { error: 'Invalid binder preset' }); return; }
  const periodLabel = str(parsed.data, 'periodLabel', '2026-12');
  const basis = str(parsed.data, 'basis', 'accrual') === 'cash' ? 'cash' : 'accrual';
  const books = Books.open(session.activeBooksPath);
  try {
    const outDir = join(session.dataDir, 'workpapers', clientId, 'binders', `${periodLabel}-${rawPreset}`);
    const result = exportEngagementBinder({
      books,
      clientId,
      clientName: books.status().name,
      periodLabel,
      outDir,
      preset: rawPreset,
      basis,
      signOffLedgerPath: join(session.dataDir, 'signing-ledger.json'),
    });
    appendClientAccessAudit(session.dataDir, { seatId: seat.seatId, clientId, action: 'export', detail: `Exported binder ${rawPreset}` });
    sendJson(res, HTTP_CREATED, { ok: true, result });
  } catch (err) {
    sendJson(res, HTTP_BAD_REQUEST, { error: err instanceof SaError ? err.message : 'Binder export failed' });
  } finally {
    books.close();
  }
}

const ROUND6_HANDLERS: ReadonlyMap<
  string,
  (session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse, searchParams: URLSearchParams) => Promise<void> | void
> = new Map([
  ['GET /api/workspace/config', (s, _q, r, sp) => { handleGetWorkspaceConfig(s, sp, r); }],
  ['POST /api/workspace/profile', (s, q, r) => handlePostProfile(s, q, r)],
  ['POST /api/workspace/client-override', (s, q, r) => handlePostClientOverride(s, q, r)],
  ['POST /api/workspace/custom-report', (s, q, r) => handlePostCustomReport(s, q, r)],
  ['POST /api/workspace/memorized-group', (s, q, r) => handlePostMemorizedGroup(s, q, r)],
  ['POST /api/workspace/layout', (s, q, r) => handlePostLayout(s, q, r)],
  ['GET /api/palette/search', (s, _q, r, sp) => { handlePaletteSearch(s, sp, r); }],
  ['POST /api/binder/export', (s, q, r) => handleBinderExport(s, q, r)],
]);

/** Dispatches Round 6 API routes (Workspace, Palette, Binder, ACL). Returns true when handled. */
export async function handleRound6ApiRoute(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  route: { readonly pathname: string; readonly searchParams: URLSearchParams },
): Promise<boolean> {
  const handler = ROUND6_HANDLERS.get(`${(req.method ?? 'GET').toUpperCase()} ${route.pathname}`);
  if (handler) {
    await handler(session, req, res, route.searchParams);
    return true;
  }
  if (await handleAclApiRoute(session, req, res, route.pathname)) return true;
  if (await handleIntakeTrayApiRoute(session, req, res, route.pathname)) return true;
  return handlePracticeApiRoute(session, req, res, route.pathname);
}
