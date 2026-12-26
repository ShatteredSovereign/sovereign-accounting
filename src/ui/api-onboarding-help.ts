/**
 * Loopback HTTP API routes for Guided Onboarding, IRC §7216 Cloud-AI Archive Gate (/api/onboarding/*),
 * and the Isolated Offline Semantic Help Wiki (/api/help-wiki/*).
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { getHelpArticle, listHelpArticles, searchHelpWiki } from '../help-wiki/index.ts';
import {
  acknowledgeSection7216,
  evaluateArchiveAiAccess,
  initOnboarding,
  isValidBusinessPreset,
  listBusinessPresets,
  loadOnboardingState,
  mapLegacyArchiveInOnboarding,
  recordClient7216Consent,
  revokeClient7216Consent,
} from '../onboarding/index.ts';
import { readJsonBody, sendJson } from './security.ts';
import type { UiWorkspaceSession } from './workspace-state.ts';

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;

function strField(data: Record<string, unknown>, key: string): string {
  const v = data[key];
  return typeof v === 'string' ? v.trim() : '';
}

function errorStatus(err: unknown): number {
  const code = typeof err === 'object' && err !== null && 'code' in err ? (err as { code?: string }).code : undefined;
  return code === 'NOT_ALLOWED' ? HTTP_FORBIDDEN : HTTP_BAD_REQUEST;
}

function optStr(data: Record<string, unknown>, key: string, outKey: string = key): Record<string, string> {
  const v = strField(data, key);
  return v.length > 0 ? { [outKey]: v } : {};
}

function buildInitInput(data: Record<string, unknown>, presetId: 'cpa_firm' | 'bookkeeping_firm' | 'construction_job_costing' | 'small_business') {
  const ack = data['acknowledge7216'] === true;
  return {
    presetId,
    ...optStr(data, 'backupDir'),
    ...optStr(data, 'signingKeyId'),
    ...(data['signingKeySkipped'] === true ? { signingKeySkipped: true } : {}),
    ...(ack ? { acknowledge7216: true, acknowledgedBy: strField(data, 'acknowledgedBy') || 'owner' } : {}),
  };
}

async function handleInitOnboarding(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const presetRaw = strField(parsed.data, 'presetId') || 'small_business';
  if (!isValidBusinessPreset(presetRaw)) {
    sendJson(res, HTTP_BAD_REQUEST, { error: `Invalid business preset: "${presetRaw}"` });
    return;
  }
  try {
    const state = initOnboarding(session.dataDir, buildInitInput(parsed.data, presetRaw));
    sendJson(res, HTTP_OK, { state, presets: listBusinessPresets() });
  } catch (err) {
    sendJson(res, errorStatus(err), { error: (err as Error).message });
  }
}

async function handleAck7216(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  try {
    const state = acknowledgeSection7216(session.dataDir, strField(parsed.data, 'acknowledgedBy') || 'owner');
    sendJson(res, HTTP_OK, { state });
  } catch (err) {
    sendJson(res, errorStatus(err), { error: (err as Error).message });
  }
}

async function handleMapArchive(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  try {
    const archiveRootDir = strField(parsed.data, 'archiveRootDir');
    const customPattern = strField(parsed.data, 'customPattern');
    const state = mapLegacyArchiveInOnboarding(
      session.dataDir,
      archiveRootDir,
      customPattern ? { customPattern } : {},
    );
    sendJson(res, HTTP_OK, { state, archiveMapping: state.archiveMapping });
  } catch (err) {
    sendJson(res, errorStatus(err), { error: (err as Error).message });
  }
}

async function handleGrantConsent(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  try {
    const state = recordClient7216Consent(session.dataDir, {
      clientUuid: strField(parsed.data, 'clientUuid'),
      provider: strField(parsed.data, 'provider'),
      grantedBy: strField(parsed.data, 'grantedBy') || 'owner',
      ...optStr(parsed.data, 'clientLabel'),
      ...optStr(parsed.data, 'downstreamProvider'),
      ...optStr(parsed.data, 'expiresAt'),
      ...optStr(parsed.data, 'note'),
    });
    sendJson(res, HTTP_OK, { state });
  } catch (err) {
    sendJson(res, errorStatus(err), { error: (err as Error).message });
  }
}

async function handleRevokeConsent(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  try {
    const state = revokeClient7216Consent(session.dataDir, {
      clientUuid: strField(parsed.data, 'clientUuid'),
      provider: strField(parsed.data, 'provider'),
      ...(strField(parsed.data, 'downstreamProvider') ? { downstreamProvider: strField(parsed.data, 'downstreamProvider') } : {}),
    });
    sendJson(res, HTTP_OK, { state });
  } catch (err) {
    sendJson(res, errorStatus(err), { error: (err as Error).message });
  }
}

async function handleCheckAiAccess(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const state = loadOnboardingState(session.dataDir);
  const decision = evaluateArchiveAiAccess(state, {
    clientUuid: strField(parsed.data, 'clientUuid'),
    provider: strField(parsed.data, 'provider'),
    ...(strField(parsed.data, 'downstreamProvider') ? { downstreamProvider: strField(parsed.data, 'downstreamProvider') } : {}),
  });
  sendJson(res, decision.allowed ? HTTP_OK : HTTP_FORBIDDEN, { decision });
}

function handleHelpArticle(searchParams: URLSearchParams, res: ServerResponse): void {
  const slug = searchParams.get('slug') ?? '';
  const article = getHelpArticle(slug);
  if (article === null) {
    sendJson(res, HTTP_NOT_FOUND, { error: `Help article not found: "${slug}"` });
    return;
  }
  sendJson(res, HTTP_OK, { isolated: true, article });
}

function handleHelpSearch(searchParams: URLSearchParams, res: ServerResponse): void {
  const q = searchParams.get('q') ?? '';
  const limitRaw = searchParams.get('limit');
  const limit = limitRaw !== null && limitRaw.trim().length > 0 ? Number(limitRaw) : undefined;
  sendJson(res, HTTP_OK, searchHelpWiki(q, limit));
}

type RouteFn = (
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  searchParams: URLSearchParams,
) => void | Promise<void>;

const ROUTES: ReadonlyMap<string, RouteFn> = new Map<string, RouteFn>([
  ['GET /api/onboarding/status', (s, _q, r) => { sendJson(r, HTTP_OK, { state: loadOnboardingState(s.dataDir), presets: listBusinessPresets() }); }],
  ['POST /api/onboarding/init', (s, q, r) => handleInitOnboarding(s, q, r)],
  ['POST /api/onboarding/acknowledge-7216', (s, q, r) => handleAck7216(s, q, r)],
  ['POST /api/onboarding/map-archive', (s, q, r) => handleMapArchive(s, q, r)],
  ['POST /api/onboarding/consent', (s, q, r) => handleGrantConsent(s, q, r)],
  ['POST /api/onboarding/consent/revoke', (s, q, r) => handleRevokeConsent(s, q, r)],
  ['POST /api/onboarding/check-ai-access', (s, q, r) => handleCheckAiAccess(s, q, r)],
  ['GET /api/help-wiki/list', (_s, _q, r) => { sendJson(r, HTTP_OK, { isolated: true, articles: listHelpArticles() }); }],
  ['GET /api/help-wiki/article', (_s, _q, r, sp) => { handleHelpArticle(sp, r); }],
  ['GET /api/help-wiki/search', (_s, _q, r, sp) => { handleHelpSearch(sp, r); }],
]);

/** Dispatches `/api/onboarding/*` and `/api/help-wiki/*` routes; returns true if handled. */
export async function handleOnboardingHelpApiRoute(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  ctx: { readonly pathname: string; readonly searchParams: URLSearchParams },
): Promise<boolean> {
  const handler = ROUTES.get(`${req.method ?? 'GET'} ${ctx.pathname}`);
  if (handler === undefined) return false;
  await handler(session, req, res, ctx.searchParams);
  return true;
}
