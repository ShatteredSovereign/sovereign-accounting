/**
 * HTTP API routes for Backup Snapshots & Recovery, Workpaper Revisioning / Owner Trash,
 * and Flexible Firm Client Numbering & Relationship Graph.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  createAtomicSnapshot,
  ensureDataLayout,
  listSnapshots,
  restoreSnapshot,
  verifySnapshot,
} from '../backup/index.ts';
import {
  addRelationshipLink,
  endDateRelationship,
  loadClientGraph,
  matchArchiveFolders,
  registerClient,
  type ClientEntityKind,
  type ExternalAliasSystem,
  type RelationshipKind,
} from '../client-graph/index.ts';
import {
  listOwnerTrash,
  listWorkpapers,
  restoreWorkpaperFile,
  softDeleteWorkpaperFile,
  writeWorkpaperFile,
  type WorkpaperRestoreMode,
  type WorkpaperRole,
} from '../workpapers/index.ts';
import { readJsonBody, sendJson } from './security.ts';
import type { UiWorkspaceSession } from './workspace-state.ts';

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_FORBIDDEN = 403;

function strField(data: Record<string, unknown>, key: string): string {
  const v = data[key];
  return typeof v === 'string' ? v : '';
}

function numField(data: Record<string, unknown>, key: string): number | undefined {
  const v = data[key];
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim().length > 0) return Number(v);
  return undefined;
}

function errorStatus(err: unknown): number {
  const code = typeof err === 'object' && err !== null && 'code' in err ? (err as { code?: string }).code : undefined;
  return code === 'NOT_ALLOWED' ? HTTP_FORBIDDEN : HTTP_BAD_REQUEST;
}

async function handleCreateSnapshot(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  try {
    const retention = numField(parsed.data, 'retentionLimit');
    const triggerRaw = strField(parsed.data, 'trigger');
    if (!session.activeBooksPath) { sendJson(res, HTTP_BAD_REQUEST, { error: 'no active books open' }); return; }
    const rec = createAtomicSnapshot({
      dataDir: session.dataDir,
      booksPath: session.activeBooksPath,
      ...(triggerRaw ? { trigger: triggerRaw as 'manual' | 'nightly' | 'app-close' } : {}),
      ...(retention !== undefined ? { retentionLimit: retention } : {}),
    });
    sendJson(res, HTTP_OK, { snapshot: rec, snapshots: listSnapshots(session.dataDir) });
  } catch (err) {
    sendJson(res, errorStatus(err), { error: (err as Error).message });
  }
}

async function handleVerifySnapshot(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const snaps = listSnapshots(session.dataDir);
  const id = strField(parsed.data, 'snapshotId') || (snaps.at(-1)?.id ?? '');
  const result = verifySnapshot(session.dataDir, id);
  sendJson(res, result.ok ? HTTP_OK : HTTP_BAD_REQUEST, { verification: result });
}

async function handleRestoreSnapshot(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  try {
    const result = restoreSnapshot({
      dataDir: session.dataDir,
      snapshotId: strField(parsed.data, 'snapshotId'),
      targetDir: strField(parsed.data, 'targetDir'),
      overwrite: Boolean(parsed.data.overwrite),
    });
    sendJson(res, HTTP_OK, { restored: result });
  } catch (err) {
    sendJson(res, errorStatus(err), { error: (err as Error).message });
  }
}

async function handleWriteWorkpaper(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  try {
    const rec = writeWorkpaperFile({
      dataDir: session.dataDir,
      clientUuid: strField(parsed.data, 'clientUuid') || 'default-client',
      relativePath: strField(parsed.data, 'relativePath'),
      content: strField(parsed.data, 'content'),
      actor: strField(parsed.data, 'actor') || 'owner',
      ...(strField(parsed.data, 'note') ? { note: strField(parsed.data, 'note') } : {}),
    });
    sendJson(res, HTTP_OK, { workpaper: rec });
  } catch (err) {
    sendJson(res, errorStatus(err), { error: (err as Error).message });
  }
}

async function handleDeleteWorkpaper(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  try {
    const rec = softDeleteWorkpaperFile({
      dataDir: session.dataDir,
      clientUuid: strField(parsed.data, 'clientUuid') || 'default-client',
      relativePath: strField(parsed.data, 'relativePath'),
      actor: strField(parsed.data, 'actor') || 'staff',
    });
    sendJson(res, HTTP_OK, { workpaper: rec });
  } catch (err) {
    sendJson(res, errorStatus(err), { error: (err as Error).message });
  }
}

async function handleRestoreWorkpaper(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  try {
    const version = numField(parsed.data, 'version');
    const result = restoreWorkpaperFile({
      dataDir: session.dataDir,
      clientUuid: strField(parsed.data, 'clientUuid') || 'default-client',
      relativePath: strField(parsed.data, 'relativePath'),
      actor: strField(parsed.data, 'actor') || 'owner',
      actorRole: (strField(parsed.data, 'actorRole') || 'staff') as WorkpaperRole,
      mode: (strField(parsed.data, 'mode') || 'in-place') as WorkpaperRestoreMode,
      ...(version !== undefined ? { version } : {}),
    });
    sendJson(res, HTTP_OK, { restored: result });
  } catch (err) {
    sendJson(res, errorStatus(err), { error: (err as Error).message });
  }
}

async function handleRegisterClient(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  try {
    const aliasSys = strField(parsed.data, 'aliasSystem');
    const aliasId = strField(parsed.data, 'aliasExternalId');
    const rec = registerClient(session.dataDir, {
      clientNumber: strField(parsed.data, 'clientNumber'),
      displayName: strField(parsed.data, 'displayName'),
      entityKind: (strField(parsed.data, 'entityKind') || 'individual') as ClientEntityKind,
      externalAliases: aliasSys && aliasId ? [{ system: aliasSys as ExternalAliasSystem, externalId: aliasId }] : [],
    });
    sendJson(res, HTTP_OK, { client: rec, graph: loadClientGraph(session.dataDir) });
  } catch (err) {
    sendJson(res, errorStatus(err), { error: (err as Error).message });
  }
}

async function handleLinkClient(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  try {
    const fromYear = numField(parsed.data, 'effectiveFromYear') ?? new Date().getUTCFullYear();
    const toYear = numField(parsed.data, 'effectiveToYear');
    const pct = numField(parsed.data, 'ownershipPct');
    const link = addRelationshipLink(session.dataDir, {
      fromClientUuid: strField(parsed.data, 'fromClientUuid'),
      toClientUuid: strField(parsed.data, 'toClientUuid'),
      kind: strField(parsed.data, 'kind') as RelationshipKind,
      effectiveFromYear: fromYear,
      effectiveToYear: toYear ?? null,
      ownershipPct: pct ?? null,
    });
    sendJson(res, HTTP_OK, { link, graph: loadClientGraph(session.dataDir) });
  } catch (err) {
    sendJson(res, errorStatus(err), { error: (err as Error).message });
  }
}

async function handleEndDateLink(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  try {
    const year = numField(parsed.data, 'effectiveToYear') ?? new Date().getUTCFullYear();
    const link = endDateRelationship(session.dataDir, strField(parsed.data, 'linkId'), year);
    sendJson(res, HTTP_OK, { link, graph: loadClientGraph(session.dataDir) });
  } catch (err) {
    sendJson(res, errorStatus(err), { error: (err as Error).message });
  }
}

async function handleMatchFolders(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  try {
    const rawFolders = parsed.data.folderNames;
    const folderNames = Array.isArray(rawFolders)
      ? rawFolders.filter((x): x is string => typeof x === 'string')
      : strField(parsed.data, 'folderNamesText').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    const customPattern = strField(parsed.data, 'customPattern') || undefined;
    const preview = matchArchiveFolders(loadClientGraph(session.dataDir).clients, folderNames, {
      ...(customPattern ? { customPattern } : {}),
    });
    sendJson(res, HTTP_OK, { preview });
  } catch (err) {
    sendJson(res, errorStatus(err), { error: (err as Error).message });
  }
}

type RouteFn = (session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse, searchParams: URLSearchParams) => void | Promise<void>;

const STORAGE_GRAPH_ROUTES: ReadonlyMap<string, RouteFn> = new Map<string, RouteFn>([
  ['GET /api/backup/snapshots', (s, _q, r) => { sendJson(r, HTTP_OK, { layout: ensureDataLayout(s.dataDir), snapshots: listSnapshots(s.dataDir) }); }],
  ['POST /api/backup/snapshots', (s, q, r) => handleCreateSnapshot(s, q, r)],
  ['POST /api/backup/snapshots/verify', (s, q, r) => handleVerifySnapshot(s, q, r)],
  ['POST /api/backup/snapshots/restore', (s, q, r) => handleRestoreSnapshot(s, q, r)],
  ['GET /api/workpapers', (s, _q, r, sp) => {
    const cid = sp.get('clientUuid') || 'default-client';
    sendJson(r, HTTP_OK, { clientUuid: cid, workpapers: listWorkpapers(s.dataDir, cid), trash: listOwnerTrash(s.dataDir, cid) });
  }],
  ['POST /api/workpapers/write', (s, q, r) => handleWriteWorkpaper(s, q, r)],
  ['POST /api/workpapers/delete', (s, q, r) => handleDeleteWorkpaper(s, q, r)],
  ['POST /api/workpapers/restore', (s, q, r) => handleRestoreWorkpaper(s, q, r)],
  ['GET /api/clients/graph', (s, _q, r) => { sendJson(r, HTTP_OK, { graph: loadClientGraph(s.dataDir) }); }],
  ['POST /api/clients/register', (s, q, r) => handleRegisterClient(s, q, r)],
  ['POST /api/clients/link', (s, q, r) => handleLinkClient(s, q, r)],
  ['POST /api/clients/link/end-date', (s, q, r) => handleEndDateLink(s, q, r)],
  ['POST /api/clients/match-folders', (s, q, r) => handleMatchFolders(s, q, r)],
]);

/** Handles /api/backup/snapshots*, /api/workpapers*, and /api/clients* routes. */
export async function handleStorageGraphApiRoute(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  ctx: { readonly pathname: string; readonly searchParams: URLSearchParams },
): Promise<boolean> {
  const key = `${(req.method ?? 'GET').toUpperCase()} ${ctx.pathname}`;
  const handler = STORAGE_GRAPH_ROUTES.get(key);
  if (handler === undefined) return false;
  await handler(session, req, res, ctx.searchParams);
  return true;
}
