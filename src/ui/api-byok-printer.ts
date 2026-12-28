/**
 * API routes for 6-Provider BYOK Assistant Chat, Spend Guardrails, Client Cost Ledger
 * (JSON/CSV pass-through export), and Printer Profiles / Plain-Paper Alignment Calibration.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleHubAndLicenseApiRoute } from './api-hub-license.ts';
import {
  deletePrinterProfile,
  getPrinterProfile,
  listPrinterProfiles,
  renderAlignmentTestHtml,
  renderAlignmentTestSvg,
  savePrinterProfile,
  type CheckStockTemplateId,
  type OffsetUnit,
  type PaperSizeId,
  type PrintDocumentType,
} from '../printer/index.ts';
import {
  BudgetExceededError,
  exportPassThroughCsv,
  exportPassThroughJson,
  type ByokProviderId,
  type ByokRuntimeProvider,
  type ByokTaskIntent,
} from '../suite/byok/index.ts';
import { handleStorageGraphApiRoute } from './api-storage-graph.ts';
import { readJsonBody, sendJson, sendText } from './security.ts';
import type { UiWorkspaceSession } from './workspace-state.ts';

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const HTTP_PAYMENT_REQUIRED = 402;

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

async function handleSaveByokConfig(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  try {
    const sessionCap = numField(parsed.data, 'sessionCapCents');
    const dailyCap = numField(parsed.data, 'dailyCapCents');
    const config = session.byokService.updateConfig({
      provider: (strField(parsed.data, 'provider') || 'deterministic') as ByokRuntimeProvider,
      endpointUrl: strField(parsed.data, 'endpointUrl'),
      tier1Model: strField(parsed.data, 'tier1Model'),
      tier2Model: strField(parsed.data, 'tier2Model'),
      tier3Model: strField(parsed.data, 'tier3Model'),
      ...(sessionCap === undefined ? {} : { sessionCapCents: sessionCap }),
      ...(dailyCap === undefined ? {} : { dailyCapCents: dailyCap }),
      apiKey: strField(parsed.data, 'apiKey'),
      irc7216Acknowledged: parsed.data['irc7216Acknowledged'] === true,
    });
    sendJson(res, HTTP_OK, { config, budget: session.byokService.budgetGuard.getSnapshot() });
  } catch (err) {
    sendJson(res, HTTP_BAD_REQUEST, { error: (err as Error).message });
  }
}

function handleClearByokKey(session: UiWorkspaceSession, res: ServerResponse): void {
  const config = session.byokService.clearApiKey();
  sendJson(res, HTTP_OK, { config, budget: session.byokService.budgetGuard.getSnapshot() });
}

async function handleUpdateByokRate(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  try {
    const updated = session.byokService.rateTable.setRate({
      provider: strField(parsed.data, 'provider') as ByokProviderId,
      model: strField(parsed.data, 'model'),
      inputMicroCentsPer1M: numField(parsed.data, 'inputMicroCentsPer1M') ?? Number.NaN,
      outputMicroCentsPer1M: numField(parsed.data, 'outputMicroCentsPer1M') ?? Number.NaN,
      cachedInputMicroCentsPer1M: numField(parsed.data, 'cachedInputMicroCentsPer1M') ?? 0,
    });
    sendJson(res, HTTP_OK, { rate: updated, rates: session.byokService.rateTable.listRates() });
  } catch (err) {
    sendJson(res, HTTP_BAD_REQUEST, { error: (err as Error).message });
  }
}

async function handleByokChat(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  try {
    const intentRaw = strField(parsed.data, 'intent') || 'support-qa';
    const maxTokens = numField(parsed.data, 'maxTokens');
    const result = await session.byokService.chat({
      prompt: strField(parsed.data, 'prompt'),
      intent: intentRaw as ByokTaskIntent,
      clientId: strField(parsed.data, 'clientId'),
      engagementId: strField(parsed.data, 'engagementId'),
      escalateRequested: parsed.data['escalateRequested'] === true,
      ...(maxTokens === undefined ? {} : { maxTokens }),
      activeBooksPath: session.activeBooksPath,
    });
    sendJson(res, HTTP_OK, result);
  } catch (err) {
    const status = err instanceof BudgetExceededError ? HTTP_PAYMENT_REQUIRED : HTTP_BAD_REQUEST;
    sendJson(res, status, { error: (err as Error).message });
  }
}

function parseExportFilter(searchParams: URLSearchParams): { readonly clientId?: string; readonly engagementId?: string } {
  const clientId = (searchParams.get('clientId') ?? '').trim();
  const engagementId = (searchParams.get('engagementId') ?? '').trim();
  return {
    ...(clientId.length > 0 ? { clientId } : {}),
    ...(engagementId.length > 0 ? { engagementId } : {}),
  };
}

function handleByokExport(
  session: UiWorkspaceSession,
  searchParams: URLSearchParams,
  res: ServerResponse,
): void {
  const format = (searchParams.get('format') ?? 'json').toLowerCase();
  const entries = session.byokService.ledger.list(parseExportFilter(searchParams));
  if (format === 'csv') {
    res.setHeader('Content-Disposition', 'attachment; filename="byok-passthrough-costs.csv"');
    sendText(res, HTTP_OK, 'text/csv; charset=utf-8', exportPassThroughCsv(entries));
    return;
  }
  sendJson(res, HTTP_OK, exportPassThroughJson(entries));
}

function parseSavePrinterInput(data: Record<string, unknown>) {
  const id = strField(data, 'id');
  const rawTemplate = strField(data, 'checkStockTemplate');
  return {
    ...(id.length > 0 ? { id } : {}),
    name: strField(data, 'name'),
    documentType: strField(data, 'documentType') as PrintDocumentType,
    checkStockTemplate: rawTemplate.length > 0 ? (rawTemplate as CheckStockTemplateId) : null,
    offsetX: numField(data, 'offsetX') ?? Number.NaN,
    offsetY: numField(data, 'offsetY') ?? Number.NaN,
    unit: (strField(data, 'unit') || 'mm') as OffsetUnit,
    paperSize: (strField(data, 'paperSize') || 'letter') as PaperSizeId,
  };
}

async function handleSavePrinterProfile(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  try {
    const profile = savePrinterProfile(session.dataDir, parseSavePrinterInput(parsed.data));
    sendJson(res, HTTP_OK, { profile, profiles: listPrinterProfiles(session.dataDir) });
  } catch (err) {
    sendJson(res, HTTP_BAD_REQUEST, { error: (err as Error).message });
  }
}

async function handleDeletePrinterProfile(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const id = strField(parsed.data, 'id');
  const deleted = deletePrinterProfile(session.dataDir, id);
  if (!deleted) {
    sendJson(res, HTTP_NOT_FOUND, { error: `Printer profile not found: ${id}` });
    return;
  }
  sendJson(res, HTTP_OK, { deleted: true, id, profiles: listPrinterProfiles(session.dataDir) });
}

function handlePrinterTestPage(
  session: UiWorkspaceSession,
  searchParams: URLSearchParams,
  res: ServerResponse,
): void {
  const id = searchParams.get('id') ?? 'default-payroll-check';
  const format = (searchParams.get('format') ?? 'html').toLowerCase();
  const profile = getPrinterProfile(session.dataDir, id);
  if (profile === null) {
    sendJson(res, HTTP_NOT_FOUND, { error: `Printer profile not found: ${id}` });
    return;
  }
  if (format === 'svg') {
    sendText(res, HTTP_OK, 'image/svg+xml; charset=utf-8', renderAlignmentTestSvg(profile));
    return;
  }
  sendText(res, HTTP_OK, 'text/html; charset=utf-8', renderAlignmentTestHtml(profile));
}

type ByokPrinterRoute = (
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  searchParams: URLSearchParams,
) => void | Promise<void>;

const BYOK_PRINTER_ROUTES: ReadonlyMap<string, ByokPrinterRoute> = new Map<string, ByokPrinterRoute>([
  ['GET /api/byok/state', (s, _q, r) => { sendJson(r, HTTP_OK, s.byokService.getStateSnapshot()); }],
  ['POST /api/byok/config', (s, q, r) => handleSaveByokConfig(s, q, r)],
  ['POST /api/byok/clear-key', (s, _q, r) => { handleClearByokKey(s, r); }],
  ['POST /api/byok/rates', (s, q, r) => handleUpdateByokRate(s, q, r)],
  ['POST /api/byok/chat', (s, q, r) => handleByokChat(s, q, r)],
  ['GET /api/byok/export', (s, _q, r, sp) => { handleByokExport(s, sp, r); }],
  ['GET /api/printer/profiles', (s, _q, r) => { sendJson(r, HTTP_OK, { profiles: listPrinterProfiles(s.dataDir) }); }],
  ['POST /api/printer/profiles', (s, q, r) => handleSavePrinterProfile(s, q, r)],
  ['POST /api/printer/profiles/delete', (s, q, r) => handleDeletePrinterProfile(s, q, r)],
  ['GET /api/printer/test-page', (s, _q, r, sp) => { handlePrinterTestPage(s, sp, r); }],
]);

/** Dispatches /api/byok/* and /api/printer/* routes. */
export async function handleByokPrinterApiRoute(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  ctx: { readonly pathname: string; readonly searchParams: URLSearchParams },
): Promise<boolean> {
  const key = `${(req.method ?? 'GET').toUpperCase()} ${ctx.pathname}`;
  const handler = BYOK_PRINTER_ROUTES.get(key);
  if (handler === undefined) {
    if (await handleHubAndLicenseApiRoute(session, req, res, ctx)) return true;
    return handleStorageGraphApiRoute(session, req, res, ctx);
  }
  await handler(session, req, res, ctx.searchParams);
  return true;
}
