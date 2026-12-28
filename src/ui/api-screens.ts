/**
 * Live JSON API handlers for all P6 interactive workspace screens.
 * Runs against the real Books SQLite ledger, intake parsers, reconciliation,
 * subledgers, checklists, and audit bundle engine (zero mocked data).
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { createAuditBundle, verifyAuditBundle } from '../bundle/index.ts';
import { Books, parseMoney, type EntryDraft } from '../core/index.ts';
import type { ChecklistEntityType, ChecklistSignoffAnswer } from '../firm/index.ts';
import { assertPdfMagicBytes, extractPdfForIntake, parseBankCsv, parseOfxStatement } from '../intake/index.ts';
import { cardProfileKeepsParsedSigns, detectCardSignConvention, ledgerAmountForIntakeAccount } from '../intake/card-sign.ts';
import { importXlsxEdits } from '../xlsx/index.ts';
import { handleBuyerApiRoute, importTrialBalanceCsv, shouldImportTrialBalance } from './api-buyer.ts';
import type { UiDebugLogger } from './debug-log.ts';
import { readJsonBody, sendJson } from './security.ts';
import { setViewDensity, type UiWorkspaceSession } from './workspace-state.ts';

const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_BAD_REQUEST = 400;
const DEFAULT_OFFSET_ACCOUNT = '6999';
const VALID_CHECKLIST_ANSWERS: ReadonlySet<string> = new Set(['yes', 'no', 'na', 'needs-client-info']);

interface ScreenRouteCtx {
  readonly session: UiWorkspaceSession;
  readonly req: IncomingMessage;
  readonly res: ServerResponse;
  readonly pathname: string;
  readonly searchParams: URLSearchParams;
  readonly debugLogger: UiDebugLogger | null;
}

type ScreenHandler = (ctx: ScreenRouteCtx) => Promise<void> | void;

function strField(data: Record<string, unknown>, key: string, fallback = ''): string {
  const val = data[key];
  return typeof val === 'string' ? val.trim() : fallback;
}

function firstHumanActor(books: Books): string {
  const human = books.actors().find((a) => a.kind === 'human');
  if (human !== undefined) return human.handle;
  books.addActor({ handle: 'owner', kind: 'human', displayName: 'Owner' }, 'system');
  return 'owner';
}

function ensureAccount(
  books: Books,
  spec: { readonly number: string; readonly name: string; readonly cls: 'A' | 'R' | 'X' },
  by: string,
): void {
  if (!books.accounts().some((a) => a.number === spec.number)) {
    books.addAccount({ number: spec.number, name: spec.name, class: spec.cls }, by);
  }
}

function proposeStatementRows(
  books: Books,
  opts: { readonly bankAccount: string; readonly sourceNo: string; readonly actor: string; readonly profile?: string },
  rows: readonly { readonly date: string; readonly description: string; readonly amountCents: bigint }[],
): number[] {
  ensureAccount(books, { number: opts.bankAccount, name: 'Checking / Bank', cls: 'A' }, opts.actor);
  ensureAccount(books, { number: DEFAULT_OFFSET_ACCOUNT, name: 'Uncategorized Activity', cls: 'X' }, opts.actor);
  const accountClass = books.accounts().find((a) => a.number === opts.bankAccount)?.class ?? 'A';
  const profile = opts.profile ?? 'generic';
  const convention = cardProfileKeepsParsedSigns(profile, 'auto')
    ? 'charge-negative'
    : detectCardSignConvention(rows.map((r) => ({ amountCents: r.amountCents, description: r.description })));
  const ids: number[] = [];
  for (const row of rows) {
    if (row.amountCents === 0n) continue;
    const ledgerCents = ledgerAmountForIntakeAccount(row.amountCents, accountClass, profile, convention);
    const draft: EntryDraft = {
      date: row.date,
      memo: row.description || 'Imported bank transaction',
      lines: [
        { account: opts.bankAccount, amountCents: ledgerCents },
        { account: DEFAULT_OFFSET_ACCOUNT, amountCents: -ledgerCents },
      ],
      cites: [{ source: opts.sourceNo }],
    };
    ids.push(books.propose(draft, opts.actor).id);
  }
  return ids;
}

async function ingestPdfBytes(rawBytes: Buffer): Promise<{ readonly format: string; readonly proposedIds: number[] }> {
  assertPdfMagicBytes(rawBytes);
  try {
    await extractPdfForIntake(rawBytes);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (!msg.includes('sovereign-pdf-extract')) throw err;
  }
  return { format: 'pdf', proposedIds: [] };
}

async function ingestByExtension(
  books: Books,
  rawBytes: Buffer,
  opts: { readonly lowerName: string; readonly bankAccount: string; readonly sourceNo: string; readonly actor: string },
): Promise<{ readonly format: string; readonly proposedIds: number[] }> {
  if (opts.lowerName.endsWith('.ofx') || opts.lowerName.endsWith('.qfx')) {
    const stmt = parseOfxStatement(rawBytes.toString('utf8'));
    const rows = stmt.transactions.map((t) => ({ date: t.date, description: t.name || t.memo, amountCents: t.amountCents }));
    return { format: 'ofx', proposedIds: proposeStatementRows(books, { ...opts, profile: 'ofx' }, rows) };
  }
  if (opts.lowerName.endsWith('.xlsx')) {
    const imported = importXlsxEdits(books, rawBytes, opts.actor);
    return { format: 'xlsx', proposedIds: imported.createdProposals.map((p) => p.id) };
  }
  if (opts.lowerName.endsWith('.pdf')) return ingestPdfBytes(rawBytes);
  const stmt = parseBankCsv(rawBytes);
  const rows = stmt.rows.map((r) => ({ date: r.date, description: r.description, amountCents: r.amountCents }));
  return { format: 'csv', proposedIds: proposeStatementRows(books, { ...opts, profile: stmt.profile }, rows) };
}

function stageUploadedBytes(rootDir: string, filename: string, rawBytes: Buffer): { readonly safeName: string; readonly filePath: string } {
  const stagingDir = mkdtempSync(join(rootDir, '.sa-ui-import-'));
  const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, '_') || 'upload.dat';
  const filePath = join(stagingDir, safeName);
  writeFileSync(filePath, rawBytes);
  return { safeName, filePath };
}

async function handleFileImport(ctx: ScreenRouteCtx): Promise<void> {
  const booksPath = ctx.session.activeBooksPath;
  if (booksPath === null) { sendJson(ctx.res, HTTP_BAD_REQUEST, { error: 'No active books initialized' }); return; }
  const parsed = await readJsonBody(ctx.req);
  if (!parsed.ok) { sendJson(ctx.res, parsed.status, { error: parsed.error }); return; }
  const filename = strField(parsed.data, 'filename', 'statement.csv');
  const contentBase64 = strField(parsed.data, 'contentBase64');
  const rawBytes = contentBase64 !== '' ? Buffer.from(contentBase64, 'base64') : Buffer.from(strField(parsed.data, 'content'), 'utf8');
  const bankAccount = strField(parsed.data, 'bankAccount', '1000');

  const books = Books.open(booksPath);
  try {
    const actor = firstHumanActor(books);
    const { safeName, filePath } = stageUploadedBytes(ctx.session.rootDir, filename, rawBytes);
    const lowerName = filename.toLowerCase();
    const csvText = rawBytes.toString('utf8');
    if (shouldImportTrialBalance(strField(parsed.data, 'kind', 'auto'), filename, csvText)) {
      const imported = importTrialBalanceCsv(books, csvText, actor, booksPath);
      sendJson(ctx.res, HTTP_CREATED, { ok: true, format: 'trial-balance', bytes: rawBytes.length, proposedCount: imported.importedCount, accountsCreated: imported.accountsCreated });
      return;
    }
    const ingested = lowerName.endsWith('.xlsx')
      ? { format: 'xlsx', proposedIds: importXlsxEdits(books, rawBytes, actor).createdProposals.map((p) => p.id) }
      : await ingestByExtension(books, rawBytes, {
          lowerName,
          bankAccount,
          sourceNo: books.addSource({ path: filePath, provenance: 'client' }, actor).displayNo,
          actor,
        });
    ctx.session.lastImportBatchId = `batch-${String(Date.now())}`;
    ctx.session.lastImportProposalIds = ingested.proposedIds;
    ctx.debugLogger?.record('file_import', { filename: safeName, format: ingested.format, bytes: rawBytes.length, proposed: ingested.proposedIds.length });
    sendJson(ctx.res, HTTP_CREATED, { ok: true, format: ingested.format, bytes: rawBytes.length, proposedCount: ingested.proposedIds.length, proposedIds: ingested.proposedIds });
  } finally {
    books.close();
  }
}

function approveTargetProposals(books: Books, proposalId: unknown): number[] {
  const actor = firstHumanActor(books);
  const targets = typeof proposalId === 'number' ? [books.proposal(proposalId)] : books.proposals('open');
  const posted: number[] = [];
  for (const p of targets) {
    if (p.postedAs !== null) continue;
    const subj = books.subject(`proposal:${String(p.id)}`);
    books.sign({ subject: subj.ref, role: 'approver', statement: 'Approved in sa ui', contentHash: subj.contentHash }, actor);
    posted.push(books.post(p.id, actor).number);
  }
  return posted;
}

async function handleApproveProposals(ctx: ScreenRouteCtx): Promise<void> {
  if (ctx.session.activeBooksPath === null) { sendJson(ctx.res, HTTP_BAD_REQUEST, { error: 'No active books initialized' }); return; }
  const parsed = await readJsonBody(ctx.req);
  if (!parsed.ok) { sendJson(ctx.res, parsed.status, { error: parsed.error }); return; }
  const books = Books.open(ctx.session.activeBooksPath);
  try {
    const postedEntries = approveTargetProposals(books, parsed.data['proposalId']);
    sendJson(ctx.res, HTTP_OK, { ok: true, postedCount: postedEntries.length, postedEntries });
  } finally {
    books.close();
  }
}

async function handleViewDensity(ctx: ScreenRouteCtx): Promise<void> {
  const parsed = await readJsonBody(ctx.req);
  if (!parsed.ok) { sendJson(ctx.res, parsed.status, { error: parsed.error }); return; }
  const density = setViewDensity(ctx.session, strField(parsed.data, 'density'));
  sendJson(ctx.res, HTTP_OK, { ok: true, viewDensity: density });
}

function handleRollbackBatch(ctx: ScreenRouteCtx): void {
  const cleared = ctx.session.lastImportProposalIds.length;
  ctx.session.lastImportProposalIds = [];
  ctx.session.lastImportBatchId = null;
  sendJson(ctx.res, HTTP_OK, { ok: true, clearedBatchCount: cleared });
}

async function handleReconcileUpdate(ctx: ScreenRouteCtx): Promise<void> {
  const parsed = await readJsonBody(ctx.req);
  if (!parsed.ok) { sendJson(ctx.res, parsed.status, { error: parsed.error }); return; }
  const endingRaw = strField(parsed.data, 'statementEnding');
  if (endingRaw !== '') ctx.session.statementEndingCents = parseMoney(endingRaw.replace(/[$,\s]/g, ''));
  const toggleId = strField(parsed.data, 'toggleId');
  if (toggleId !== '') {
    if (ctx.session.clearedEntryIds.has(toggleId)) ctx.session.clearedEntryIds.delete(toggleId);
    else ctx.session.clearedEntryIds.add(toggleId);
  }
  sendJson(ctx.res, HTTP_OK, {
    ok: true,
    statementEndingCents: ctx.session.statementEndingCents.toString(),
    clearedCount: ctx.session.clearedEntryIds.size,
  });
}

async function handleArapCreate(ctx: ScreenRouteCtx): Promise<void> {
  const parsed = await readJsonBody(ctx.req);
  if (!parsed.ok) { sendJson(ctx.res, parsed.status, { error: parsed.error }); return; }
  const kind = strField(parsed.data, 'kind') === 'ap' ? 'ap' : 'ar';
  const counterparty = strField(parsed.data, 'counterparty');
  const dueDate = strField(parsed.data, 'dueDate', new Date().toISOString().slice(0, 10));
  const amountRaw = strField(parsed.data, 'amount', '0').replace(/[$,\s]/g, '');
  if (counterparty === '') { sendJson(ctx.res, HTTP_BAD_REQUEST, { error: 'counterparty is required' }); return; }
  const list = kind === 'ap' ? ctx.session.apDocs : ctx.session.arDocs;
  const docId = `DOC-${String(list.length + 1)}`;
  const partyId = counterparty.toLowerCase().replace(/[^a-z0-9]+/g, '-') || docId;
  list.push({ docId, partyId, partyName: counterparty, issueDate: dueDate, dueDate, totalCents: parseMoney(amountRaw), paidCents: 0n });
  sendJson(ctx.res, HTTP_CREATED, { ok: true, id: docId, count: list.length });
}

function handleReportDrill(ctx: ScreenRouteCtx): void {
  if (ctx.session.activeBooksPath === null) { sendJson(ctx.res, HTTP_BAD_REQUEST, { error: 'No active books initialized' }); return; }
  const account = ctx.searchParams.get('account') ?? '';
  const books = Books.open(ctx.session.activeBooksPath);
  try {
    const ledger = books.generalLedger(account === '' ? {} : { account });
    const lines = ledger.flatMap((acct) =>
      acct.lines.map((l) => ({
        account: acct.account,
        accountName: acct.name,
        entryNumber: l.entry,
        date: l.date,
        memo: l.memo,
        amountCents: l.amountCents.toString(),
      })),
    );
    sendJson(ctx.res, HTTP_OK, { account, lines, sourceCount: books.sources().length });
  } finally {
    books.close();
  }
}

async function handleChecklistSignoff(ctx: ScreenRouteCtx): Promise<void> {
  const parsed = await readJsonBody(ctx.req);
  if (!parsed.ok) { sendJson(ctx.res, parsed.status, { error: parsed.error }); return; }
  const entity = strField(parsed.data, 'entity');
  if (entity !== '') ctx.session.checklistEntity = entity as ChecklistEntityType;
  const itemId = strField(parsed.data, 'itemId');
  if (itemId !== '') {
    const rawAns = strField(parsed.data, 'answer', 'yes');
    if (!VALID_CHECKLIST_ANSWERS.has(rawAns)) {
      sendJson(ctx.res, HTTP_BAD_REQUEST, { error: `Invalid checklist answer: ${rawAns}` });
      return;
    }
    ctx.session.checklistSignoffs.set(itemId, { itemId, answer: rawAns as ChecklistSignoffAnswer, signedBy: 'owner', note: 'Signed off in sa ui' });
  }
  sendJson(ctx.res, HTTP_OK, { ok: true, entity: ctx.session.checklistEntity, signedCount: ctx.session.checklistSignoffs.size });
}

function handleCreateBundle(ctx: ScreenRouteCtx): void {
  if (ctx.session.activeBooksPath === null) { sendJson(ctx.res, HTTP_BAD_REQUEST, { error: 'No active books initialized' }); return; }
  const books = Books.open(ctx.session.activeBooksPath);
  try {
    const outDir = mkdtempSync(join(ctx.session.rootDir, 'audit-bundle-'));
    const manifest = createAuditBundle(books, outDir, { taxYear: new Date().getUTCFullYear(), tier: ctx.session.activeTier });
    ctx.session.lastBundleDir = outDir;
    sendJson(ctx.res, HTTP_CREATED, { ok: true, outDir, fileCount: manifest.files.length, manifestSha256: manifest.manifestSha256 });
  } finally {
    books.close();
  }
}

function handleVerifyBundle(ctx: ScreenRouteCtx): void {
  if (ctx.session.lastBundleDir === null) { sendJson(ctx.res, HTTP_BAD_REQUEST, { error: 'Create an audit bundle first before verifying' }); return; }
  const verify = verifyAuditBundle(ctx.session.lastBundleDir);
  sendJson(ctx.res, HTTP_OK, { ok: verify.ok, verifiedFiles: verify.verifiedFiles, problems: verify.problems });
}

const SCREEN_ROUTES = new Map<string, ScreenHandler>([
  ['POST /api/view-density', handleViewDensity],
  ['POST /api/import', handleFileImport],
  ['POST /api/proposals/approve', handleApproveProposals],
  ['POST /api/rollback-batch', handleRollbackBatch],
  ['POST /api/reconcile', handleReconcileUpdate],
  ['POST /api/arap/doc', handleArapCreate],
  ['GET /api/reports/drill', handleReportDrill],
  ['POST /api/firm/checklist-signoff', handleChecklistSignoff],
  ['POST /api/firm/bundle', handleCreateBundle],
  ['POST /api/firm/verify-bundle', handleVerifyBundle],
]);

/** Handles all P6 interactive screen JSON API routes. Returns true when handled. */
export async function handleScreenApiRoute(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  route: { readonly pathname: string; readonly searchParams: URLSearchParams; readonly debugLogger: UiDebugLogger | null },
): Promise<boolean> {
  if (await handleBuyerApiRoute(session, req, res, route.pathname)) return true;
  const method = (req.method ?? 'GET').toUpperCase();
  const handler = SCREEN_ROUTES.get(`${method} ${route.pathname}`);
  if (handler === undefined) return false;
  await handler({ session, req, res, pathname: route.pathname, searchParams: route.searchParams, debugLogger: route.debugLogger });
  return true;
}
