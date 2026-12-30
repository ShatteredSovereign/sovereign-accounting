/**
 * JSON API router for the P5 `sa ui` loopback workspace server.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Books } from '../core/books.ts';
import { listCoaTemplates } from '../templates/coa-templates.ts';
import { handleExportRoute } from './api-exports.ts';
import { handleScreenApiRoute } from './api-screens.ts';
import { handleKgApiRoute } from './api-kg.ts';
import { handleMultiBookApiRoute } from './api-multibook.ts';
import { handlePlatformApiRoute } from './api-platform.ts';
import { isValidDebugEventKind, type UiDebugLogger } from './debug-log.ts';
import { readJsonBody, sendJson } from './security.ts';
import {
  listWorkspaceClients,
  runGuidedSetup,
  switchActiveClient,
  type UiWorkspaceSession,
} from './workspace-state.ts';

const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;

function strField(data: Record<string, unknown>, key: string): string {
  const v = data[key];
  return typeof v === 'string' ? v : '';
}

function handleGetStatus(session: UiWorkspaceSession, res: ServerResponse): void {
  const clients = listWorkspaceClients(session.rootDir);
  if (session.activeBooksPath === null) {
    sendJson(res, HTTP_OK, { initialized: false, tier: session.activeTier, clients, templates: listCoaTemplates() });
    return;
  }
  const books = Books.open(session.activeBooksPath);
  try {
    sendJson(res, HTTP_OK, {
      initialized: true,
      tier: session.activeTier,
      activeBooksPath: session.activeBooksPath,
      status: books.status(),
      verified: books.verify().ok,
      clients,
    });
  } finally {
    books.close();
  }
}

async function handlePostSetup(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) {
    sendJson(res, parsed.status, { error: parsed.error });
    return;
  }
  try {
    const result = runGuidedSetup(session, {
      tier: strField(parsed.data, 'tier') || 'business',
      name: strField(parsed.data, 'name'),
      ownerHandle: strField(parsed.data, 'ownerHandle') || 'owner',
      ownerName: strField(parsed.data, 'ownerName') || 'Owner',
      templateId: strField(parsed.data, 'templateId') || 'sole-prop-schedule-c',
    });
    sendJson(res, HTTP_CREATED, result);
  } catch (err) {
    sendJson(res, HTTP_BAD_REQUEST, { error: (err as Error).message });
  }
}

async function handleSwitchClient(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) {
    sendJson(res, parsed.status, { error: parsed.error });
    return;
  }
  try {
    const client = switchActiveClient(session, strField(parsed.data, 'clientId'));
    sendJson(res, HTTP_OK, { active: client });
  } catch (err) {
    sendJson(res, HTTP_NOT_FOUND, { error: (err as Error).message });
  }
}

type ApiHandler = (session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse) => void | Promise<void>;

const CORE_API_ROUTES: ReadonlyMap<string, ApiHandler> = new Map<string, ApiHandler>([
  ['GET /api/status', (s, _q, r) => { handleGetStatus(s, r); }],
  ['GET /api/clients', (s, _q, r) => { sendJson(r, HTTP_OK, { clients: listWorkspaceClients(s.rootDir) }); }],
  ['POST /api/setup', handlePostSetup],
  ['POST /api/switch-client', handleSwitchClient],
]);

async function handleDebugLog(
  req: IncomingMessage,
  res: ServerResponse,
  debugLogger: UiDebugLogger | null,
): Promise<void> {
  if (debugLogger === null) {
    sendJson(res, HTTP_OK, { logged: false });
    return;
  }
  const parsed = await readJsonBody(req);
  if (!parsed.ok) {
    sendJson(res, parsed.status, { error: parsed.error });
    return;
  }
  const kind = parsed.data['kind'];
  if (!isValidDebugEventKind(kind)) {
    sendJson(res, HTTP_BAD_REQUEST, { error: 'Invalid debug event kind' });
    return;
  }
  debugLogger.record(kind, parsed.data);
  sendJson(res, HTTP_OK, { logged: true });
}

async function dispatchExtendedApi(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  ctx: { readonly pathname: string; readonly searchParams: URLSearchParams; readonly debugLogger: UiDebugLogger | null },
): Promise<boolean> {
  if (await handleKgApiRoute(session, req, res, ctx)) return true;
  if (await handleMultiBookApiRoute(session, req, res, ctx)) return true;
  if (await handlePlatformApiRoute(session, req, res, ctx)) return true;
  return handleScreenApiRoute(session, req, res, ctx);
}

/** Handles core `/api/*` workspace shell endpoints. Returns true if handled. */
export async function handleCoreApiRoute(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  route: {
    readonly pathname: string;
    readonly searchParams?: URLSearchParams;
    readonly debugLogger?: UiDebugLogger | null;
  },
): Promise<boolean> {
  const debugLogger = route.debugLogger ?? null;
  const searchParams = route.searchParams ?? new URLSearchParams();
  const key = `${(req.method ?? 'GET').toUpperCase()} ${route.pathname}`;
  if (key === 'POST /api/debug-log') { await handleDebugLog(req, res, debugLogger); return true; }
  if (key === 'GET /api/export') { handleExportRoute(session, searchParams.get('format') ?? '', res, searchParams.get('taxYear')); return true; }
  const coreHandler = CORE_API_ROUTES.get(key);
  if (coreHandler !== undefined) { await coreHandler(session, req, res); return true; }
  return dispatchExtendedApi(session, req, res, { pathname: route.pathname, searchParams, debugLogger });
}
