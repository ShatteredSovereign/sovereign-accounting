/**
 * Platform API router: Suite Context Bus, Modules (sovereign.module.v1), Terms Clickwrap,
 * Pre-Filing Attestation, AI Settings/Chat, Manual Update Check, and Redacted Feedback.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleByokPrinterApiRoute } from './api-byok-printer.ts';
import { handleFirmIngestionApiRoute } from './api-firm-ingestion.ts';
import { handleSuiteApiRoute } from './api-suite.ts';
import {
  BUNDLED_TERMS_TEXT,
  TERMS_VERSION,
  checkTermsStatus,
  createPreFilingAttestation,
  recordTermsAcceptance,
} from '../compliance/index.ts';
import { Books } from '../core/index.ts';
import { importGlBatch, isModuleId, listModulesWithState, setModuleEnabled } from '../modules/index.ts';
import { loadAiSettings, runDeterministicToolChat, saveAiSettings, type AiProviderMode } from '../suite/ai-settings.ts';
import { readJsonBody, sendJson } from './security.ts';
import type { UiWorkspaceSession } from './workspace-state.ts';

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const APP_VERSION = '0.0.0';

function strField(data: Record<string, unknown>, key: string): string {
  const v = data[key];
  return typeof v === 'string' ? v : '';
}

async function handleUpdateContext(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  try {
    const rawYear = parsed.data['taxYear'];
    const taxYear = typeof rawYear === 'number' ? rawYear : typeof rawYear === 'string' ? Number.parseInt(rawYear, 10) : undefined;
    const next = session.contextBus.update(taxYear === undefined ? {} : { taxYear });
    sendJson(res, HTTP_OK, { context: next });
  } catch (err) {
    sendJson(res, HTTP_BAD_REQUEST, { error: (err as Error).message });
  }
}

async function handleToggleModule(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const id = strField(parsed.data, 'id');
  const enabled = parsed.data['enabled'];
  if (!isModuleId(id) || typeof enabled !== 'boolean') {
    sendJson(res, HTTP_BAD_REQUEST, { error: 'Valid module id and boolean enabled flag are required' });
    return;
  }
  try {
    const state = setModuleEnabled(session.dataDir, id, enabled);
    sendJson(res, HTTP_OK, { state, modules: listModulesWithState(session.dataDir) });
  } catch (err) {
    sendJson(res, HTTP_BAD_REQUEST, { error: (err as Error).message });
  }
}

async function handleAcceptTerms(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  if (parsed.data['accepted'] !== true) {
    sendJson(res, HTTP_BAD_REQUEST, { error: 'You must check the Terms acceptance box before continuing' });
    return;
  }
  try {
    const record = recordTermsAcceptance(session.dataDir, {
      acceptedBy: strField(parsed.data, 'acceptedBy') || 'Local User',
      firmName: strField(parsed.data, 'firmName'),
      appVersion: APP_VERSION,
    });
    sendJson(res, HTTP_OK, { record, status: checkTermsStatus(session.dataDir) });
  } catch (err) {
    sendJson(res, HTTP_BAD_REQUEST, { error: (err as Error).message });
  }
}

async function handleSaveAiSettings(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  try {
    const saved = saveAiSettings(session.dataDir, {
      provider: (strField(parsed.data, 'provider') || 'deterministic') as AiProviderMode,
      endpointUrl: strField(parsed.data, 'endpointUrl'),
      model: strField(parsed.data, 'model'),
      irc7216Acknowledged: parsed.data['irc7216Acknowledged'] === true,
    });
    sendJson(res, HTTP_OK, { settings: saved });
  } catch (err) {
    sendJson(res, HTTP_BAD_REQUEST, { error: (err as Error).message });
  }
}

async function handleAiChat(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const reply = runDeterministicToolChat(strField(parsed.data, 'prompt'), {
    dataDir: session.dataDir,
    activeBooksPath: session.activeBooksPath,
  });
  sendJson(res, HTTP_OK, reply);
}

function handleManualUpdateCheck(res: ServerResponse): void {
  sendJson(res, HTTP_OK, {
    status: 'manual-cli-ready',
    currentVersion: APP_VERSION,
    latestVersion: null,
    updateAvailable: false,
    command: 'sa check-update',
    telemetrySent: false,
  });
}

function redactFeedbackText(raw: string): string {
  return raw
    .replace(/[A-Za-z]:\\[^\s]+/g, '[REDACTED_PATH]')
    .replace(/\/(?:Users|home|workspace)\/[^\s]+/g, '[REDACTED_PATH]')
    .replace(/\b(?:sk|ghp|gho|xoxb|npm)_[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_TOKEN]');
}

async function handleFeedbackPreview(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const kind = strField(parsed.data, 'kind') || 'general';
  const title = redactFeedbackText(strField(parsed.data, 'title').trim());
  const issueUrl = `https://github.com/ShatteredSovereign/sovereign-accounting/issues/new?title=${encodeURIComponent(`[${kind}] ${title}`)}`;
  sendJson(res, HTTP_OK, { redactedTitle: title, kind, issueUrl, telemetrySent: false });
}

async function handleExportAttest(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  try {
    const ctx = session.contextBus.getState();
    const attestation = createPreFilingAttestation({
      verifiedBy: strField(parsed.data, 'verifiedBy') || ctx.activeSeatName,
      role: ctx.activeSeatRole,
      exportFormat: strField(parsed.data, 'exportFormat') || 'tax-handoff',
      acknowledged: parsed.data['acknowledged'] === true,
    });
    session.lastAttestation = attestation;
    sendJson(res, HTTP_OK, { attestation });
  } catch (err) {
    sendJson(res, HTTP_BAD_REQUEST, { error: (err as Error).message });
  }
}


function resolveHumanActor(books: Books, preferred: string): string {
  const match = books.actors().find((a) => a.handle === preferred && a.kind === 'human');
  if (match !== undefined) return match.handle;
  const firstHuman = books.actors().find((a) => a.kind === 'human');
  if (firstHuman !== undefined) return firstHuman.handle;
  books.addActor({ handle: 'owner', kind: 'human', displayName: 'Owner' }, 'system');
  return 'owner';
}

async function handleImportGlBatch(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (session.activeBooksPath === null) {
    sendJson(res, HTTP_BAD_REQUEST, { error: 'No active books initialized' });
    return;
  }
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const rawPayload = parsed.data['batch'] ?? parsed.data['payload'] ?? parsed.data;
  const books = Books.open(session.activeBooksPath);
  try {
    const actor = resolveHumanActor(books, session.contextBus.getState().activeSeatName);
    const result = importGlBatch(books, rawPayload, { actor });
    sendJson(res, HTTP_OK, {
      ok: true,
      result: {
        ...result,
        totalDebitsCents: result.totalDebitsCents.toString(),
        totalCreditsCents: result.totalCreditsCents.toString(),
      },
    });
  } catch (err) {
    sendJson(res, HTTP_BAD_REQUEST, { error: (err as Error).message });
  } finally {
    books.close();
  }
}

type RouteFn = (session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse) => void | Promise<void>;

const PLATFORM_ROUTES: ReadonlyMap<string, RouteFn> = new Map<string, RouteFn>([
  ['GET /api/context', (s, _q, r) => { sendJson(r, HTTP_OK, { context: s.contextBus.getState() }); }],
  ['POST /api/context', handleUpdateContext],
  ['GET /api/modules', (s, _q, r) => { sendJson(r, HTTP_OK, { modules: listModulesWithState(s.dataDir) }); }],
  ['POST /api/modules/toggle', handleToggleModule],
  ['POST /api/modules/import-gl-batch', handleImportGlBatch],
  ['GET /api/terms', (s, _q, r) => { sendJson(r, HTTP_OK, { termsVersion: TERMS_VERSION, text: BUNDLED_TERMS_TEXT, status: checkTermsStatus(s.dataDir) }); }],
  ['POST /api/terms/accept', handleAcceptTerms],
  ['GET /api/ai/settings', (s, _q, r) => { sendJson(r, HTTP_OK, { settings: loadAiSettings(s.dataDir) }); }],
  ['POST /api/ai/settings', handleSaveAiSettings],
  ['POST /api/ai/chat', handleAiChat],
  ['POST /api/updates/check', (_s, _q, r) => { handleManualUpdateCheck(r); }],
  ['POST /api/feedback/preview', (_s, q, r) => handleFeedbackPreview(q, r)],
  ['POST /api/exports/attest', handleExportAttest],
]);

/** Handles platform routes (/api/context, /api/modules, /api/terms, /api/ai/*, /api/updates/*, /api/feedback/*). */
export async function handlePlatformApiRoute(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  ctx: { readonly pathname: string; readonly searchParams: URLSearchParams; readonly debugLogger: import('./debug-log.ts').UiDebugLogger | null },
): Promise<boolean> {
  const key = `${(req.method ?? 'GET').toUpperCase()} ${ctx.pathname}`;
  const handler = PLATFORM_ROUTES.get(key);
  if (handler !== undefined) {
    await handler(session, req, res);
    return true;
  }
  if (await handleByokPrinterApiRoute(session, req, res, ctx)) return true;
  if (await handleFirmIngestionApiRoute(session, req, res, ctx.pathname)) return true;
  return handleSuiteApiRoute(session, req, res, ctx);
}
