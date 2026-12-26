/**
 * Loopback `sa ui` JSON API routes for Full Local Payroll and Zero-Re-Key Migrations.
 * Includes opt-in `--debug-log` JSONL instrumentation.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Books } from '../core/books.ts';
import {
  commitMigration,
  previewMigration,
  type MigrationSource,
} from '../migrations/index.ts';
import {
  buildForm1099NecWorksheet,
  buildForm940Worksheet,
  buildForm941Worksheet,
  buildPayStub,
  buildW2SummaryWorksheet,
  PayrollStore,
  postPayRunToBooks,
  renderPayStubHtml,
  renderPayStubMarkdown,
  type FilingStatus,
  type PayFrequency,
  type PayrollTaxYear,
  type PayType,
  type WorkerKind,
} from '../payroll/index.ts';
import { parseCentsInput } from '../schedules/validate.ts';
import type { UiDebugLogger } from './debug-log.ts';
import { readJsonBody, sendJson } from './security.ts';
import type { UiWorkspaceSession } from './workspace-state.ts';

const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_BAD_REQUEST = 400;
const TAX_YEAR_2025: PayrollTaxYear = 2025;
const TAX_YEAR_2026: PayrollTaxYear = 2026;
const MAX_QUARTER = 4;
const VALID_SOURCES = new Set<string>(['qbo-iif', 'qbo-csv', 'xero-csv', 'wave-csv', 'trial-balance']);

function strField(d: Record<string, unknown>, k: string, fb = ''): string {
  const v = d[k];
  return typeof v === 'string' ? v.trim() : fb;
}

function numField(d: Record<string, unknown>, k: string, fb = 0): number {
  const v = d[k];
  return typeof v === 'number' && Number.isFinite(v) ? v : fb;
}

function serializeBigInts(value: unknown): unknown {
  if (typeof value === 'bigint') return value.toString();
  if (Array.isArray(value)) return value.map(serializeBigInts);
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, serializeBigInts(v)]));
  }
  return value;
}

function sendError(res: ServerResponse, err: unknown): void {
  sendJson(res, HTTP_BAD_REQUEST, { error: err instanceof Error ? err.message : String(err) });
}

function requireBooks(session: UiWorkspaceSession, res: ServerResponse): string | null {
  if (session.activeBooksPath !== null) return session.activeBooksPath;
  sendJson(res, HTTP_BAD_REQUEST, { error: 'No active books loaded' });
  return null;
}

function activeActor(books: Books): string {
  const human = books.actors().find((a) => a.kind === 'human');
  return human ? human.handle : 'owner';
}

function handlePayrollSummary(session: UiWorkspaceSession, res: ServerResponse): void {
  const booksPath = requireBooks(session, res);
  if (booksPath === null) return;
  const store = PayrollStore.open(booksPath);
  try {
    sendJson(res, HTTP_OK, serializeBigInts({ workers: store.listWorkers(), runs: store.listPayRuns() }));
  } finally {
    store.close();
  }
}

async function handlePayrollWorker(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  debugLogger: UiDebugLogger | null,
): Promise<void> {
  const booksPath = requireBooks(session, res);
  if (booksPath === null) return;
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const d = parsed.data;
  const store = PayrollStore.open(booksPath);
  try {
    const worker = store.upsertWorker({
      workerId: strField(d, 'workerId'),
      name: strField(d, 'name'),
      kind: strField(d, 'kind', 'w2') as WorkerKind,
      payType: strField(d, 'payType', 'salary') as PayType,
      payRateCents: parseCentsInput(d['payRateCents'] ?? 0, 'payRateCents'),
      payFrequency: strField(d, 'payFrequency', 'biweekly') as PayFrequency,
      filingStatus: strField(d, 'filingStatus', 'single') as FilingStatus,
      stateTaxRateBps: numField(d, 'stateTaxRateBps', 0),
      preTaxDeductionCents: parseCentsInput(d['preTaxDeductionCents'] ?? 0, 'preTaxDeductionCents'),
      postTaxDeductionCents: parseCentsInput(d['postTaxDeductionCents'] ?? 0, 'postTaxDeductionCents'),
      w9OnFile: d['w9OnFile'] === true,
      tinLast4: strField(d, 'tinLast4', ''),
    });
    debugLogger?.record('api', { route: '/api/payroll/worker', workerId: worker.workerId, kind: worker.kind });
    sendJson(res, HTTP_CREATED, { worker: serializeBigInts(worker) });
  } catch (err) {
    sendError(res, err);
  } finally {
    store.close();
  }
}

function mapRunLineInput(item: unknown): {
  workerId: string;
  regularHoursHundredths: number;
  overtimeHoursHundredths: number;
  bonusCents: bigint;
  reimbursementCents: bigint;
} {
  const r = (typeof item === 'object' && item !== null ? item : {}) as Record<string, unknown>;
  return {
    workerId: strField(r, 'workerId'),
    regularHoursHundredths: numField(r, 'regularHoursHundredths', 0),
    overtimeHoursHundredths: numField(r, 'overtimeHoursHundredths', 0),
    bonusCents: parseCentsInput(r['bonusCents'] ?? 0, 'bonusCents'),
    reimbursementCents: parseCentsInput(r['reimbursementCents'] ?? 0, 'reimbursementCents'),
  };
}

function resolveRunLines(d: Record<string, unknown>, store: PayrollStore) {
  const rawLines = Array.isArray(d['lines']) ? d['lines'] : [];
  if (rawLines.length > 0) return rawLines.map(mapRunLineInput);
  return store.listWorkers().filter((w) => w.active).map((w) => ({ workerId: w.workerId }));
}

async function handlePayrollRun(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  debugLogger: UiDebugLogger | null,
): Promise<void> {
  const booksPath = requireBooks(session, res);
  if (booksPath === null) return;
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const d = parsed.data;
  const store = PayrollStore.open(booksPath);
  try {
    const payDate = strField(d, 'payDate', new Date().toISOString().slice(0, 10));
    const periodStart = strField(d, 'periodStart', payDate);
    const periodEnd = strField(d, 'periodEnd', payDate);
    const taxYear: PayrollTaxYear = numField(d, 'taxYear', TAX_YEAR_2026) === TAX_YEAR_2025 ? TAX_YEAR_2025 : TAX_YEAR_2026;
    const idempotencyKey = strField(d, 'idempotencyKey', `ui-run-${payDate}-${periodStart}-${periodEnd}`);
    const result = store.createPayRun({ idempotencyKey, payDate, periodStart, periodEnd, taxYear, lines: resolveRunLines(d, store) });
    debugLogger?.record('api', { route: '/api/payroll/run', runId: result.run.runId, created: result.created });
    sendJson(res, HTTP_CREATED, serializeBigInts(result));
  } catch (err) {
    sendError(res, err);
  } finally {
    store.close();
  }
}

async function handlePayrollPost(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  debugLogger: UiDebugLogger | null,
): Promise<void> {
  const booksPath = requireBooks(session, res);
  if (booksPath === null) return;
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const runId = strField(parsed.data, 'runId');
  const store = PayrollStore.open(booksPath);
  const books = Books.open(booksPath);
  try {
    const result = postPayRunToBooks(store, books, runId, activeActor(books));
    debugLogger?.record('api', { route: '/api/payroll/post', runId, entryNumber: result.entryNumber, alreadyPosted: result.alreadyPosted });
    sendJson(res, HTTP_OK, serializeBigInts(result));
  } catch (err) {
    sendError(res, err);
  } finally {
    books.close();
    store.close();
  }
}

function formatStubResponse(stub: ReturnType<typeof buildPayStub>, format: string): unknown {
  if (format === 'html') return { html: renderPayStubHtml(stub) };
  if (format === 'md') return { markdown: renderPayStubMarkdown(stub) };
  return serializeBigInts(stub);
}

function handlePayrollStub(session: UiWorkspaceSession, searchParams: URLSearchParams, res: ServerResponse): void {
  const booksPath = requireBooks(session, res);
  if (booksPath === null) return;
  const store = PayrollStore.open(booksPath);
  try {
    const stub = buildPayStub(store, searchParams.get('runId') ?? '', searchParams.get('workerId') ?? '');
    sendJson(res, HTTP_OK, formatStubResponse(stub, (searchParams.get('format') ?? 'json').toLowerCase()));
  } catch (err) {
    sendError(res, err);
  } finally {
    store.close();
  }
}

type WorksheetBuilder = (store: PayrollStore, year: PayrollTaxYear, quarter: 1 | 2 | 3 | 4) => unknown;

const WORKSHEET_BUILDERS: ReadonlyMap<string, WorksheetBuilder> = new Map<string, WorksheetBuilder>([
  ['941', (s, y, q) => buildForm941Worksheet(s, y, q)],
  ['940', (s, y) => buildForm940Worksheet(s, y)],
  ['w2', (s, y) => buildW2SummaryWorksheet(s, y)],
  ['1099', (s, y) => buildForm1099NecWorksheet(s, y)],
]);

function parseWorksheetParams(sp: URLSearchParams): { year: PayrollTaxYear; quarter: 1 | 2 | 3 | 4 } {
  const year: PayrollTaxYear = Number(sp.get('year') ?? String(TAX_YEAR_2026)) === TAX_YEAR_2025 ? TAX_YEAR_2025 : TAX_YEAR_2026;
  const qRaw = Number(sp.get('quarter') ?? '1');
  const quarter = (qRaw >= 1 && qRaw <= MAX_QUARTER ? qRaw : 1) as 1 | 2 | 3 | 4;
  return { year, quarter };
}

function handlePayrollWorksheet(session: UiWorkspaceSession, searchParams: URLSearchParams, res: ServerResponse): void {
  const booksPath = requireBooks(session, res);
  if (booksPath === null) return;
  const type = (searchParams.get('type') ?? '941').toLowerCase();
  const builder = WORKSHEET_BUILDERS.get(type);
  if (builder === undefined) { sendJson(res, HTTP_BAD_REQUEST, { error: `Unknown worksheet type: ${type}` }); return; }
  const { year, quarter } = parseWorksheetParams(searchParams);
  const store = PayrollStore.open(booksPath);
  try {
    sendJson(res, HTTP_OK, serializeBigInts(builder(store, year, quarter)));
  } catch (err) {
    sendError(res, err);
  } finally {
    store.close();
  }
}

function runMigrationAction(
  booksPath: string,
  source: MigrationSource,
  content: string,
  opts: { readonly commit: boolean; readonly openingDate: string },
): unknown {
  const books = Books.open(booksPath);
  try {
    return opts.commit
      ? commitMigration(books, source, content, { booksPath, actor: activeActor(books), openingDate: opts.openingDate })
      : previewMigration(books, source, content, opts.openingDate);
  } finally {
    books.close();
  }
}

async function handleMigrationRoute(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  opts: { readonly commit: boolean; readonly debugLogger: UiDebugLogger | null },
): Promise<void> {
  const booksPath = requireBooks(session, res);
  if (booksPath === null) return;
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const source = strField(parsed.data, 'source');
  if (!VALID_SOURCES.has(source)) { sendJson(res, HTTP_BAD_REQUEST, { error: `Unsupported migration source: ${source}` }); return; }
  const content = strField(parsed.data, 'content');
  const openingDate = strField(parsed.data, 'openingDate', '2026-01-01');
  try {
    const report = runMigrationAction(booksPath, source as MigrationSource, content, { commit: opts.commit, openingDate });
    opts.debugLogger?.record('file_import', { route: opts.commit ? '/api/migrations/import' : '/api/migrations/preview', source, commit: opts.commit });
    sendJson(res, opts.commit ? HTTP_CREATED : HTTP_OK, serializeBigInts(report));
  } catch (err) {
    sendError(res, err);
  }
}

interface PmRouteCtx {
  readonly session: UiWorkspaceSession;
  readonly req: IncomingMessage;
  readonly res: ServerResponse;
  readonly sp: URLSearchParams;
  readonly dbg: UiDebugLogger | null;
}

const PM_ROUTES: ReadonlyMap<string, (c: PmRouteCtx) => void | Promise<void>> = new Map([
  ['GET /api/payroll/summary', (c) => { handlePayrollSummary(c.session, c.res); }],
  ['POST /api/payroll/worker', (c) => handlePayrollWorker(c.session, c.req, c.res, c.dbg)],
  ['POST /api/payroll/run', (c) => handlePayrollRun(c.session, c.req, c.res, c.dbg)],
  ['POST /api/payroll/post', (c) => handlePayrollPost(c.session, c.req, c.res, c.dbg)],
  ['GET /api/payroll/stub', (c) => { handlePayrollStub(c.session, c.sp, c.res); }],
  ['GET /api/payroll/worksheet', (c) => { handlePayrollWorksheet(c.session, c.sp, c.res); }],
  ['POST /api/migrations/preview', (c) => handleMigrationRoute(c.session, c.req, c.res, { commit: false, debugLogger: c.dbg })],
  ['POST /api/migrations/import', (c) => handleMigrationRoute(c.session, c.req, c.res, { commit: true, debugLogger: c.dbg })],
]);

/** Handles Local Payroll & Zero-Re-Key Migration API routes. Returns true if handled. */
export async function handlePayrollMigrationsApiRoute(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  ctx: { readonly pathname: string; readonly searchParams?: URLSearchParams; readonly debugLogger?: UiDebugLogger | null },
): Promise<boolean> {
  const key = `${(req.method ?? 'GET').toUpperCase()} ${ctx.pathname}`;
  const handler = PM_ROUTES.get(key);
  if (handler === undefined) return false;
  await handler({ session, req, res, sp: ctx.searchParams ?? new URLSearchParams(), dbg: ctx.debugLogger ?? null });
  return true;
}
