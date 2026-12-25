/**
 * Live 1-click export download handler for `GET /api/export?format=...`.
 * Streams real engine output (Excel .xlsx, QBO/Xero/Wave/FreshBooks CSV, QBD IIF, Tax Handoff JSON, Organizer HTML).
 */
import type { ServerResponse } from 'node:http';
import { Books, buildBookToTaxBridge, buildIncomeStatement, buildSixColumnTrialBalance } from '../core/index.ts';
import {
  exportBookkeeping,
  exportTaxHandoffJson,
  extractBooksExportDataset,
  type ExportFormat,
} from '../export/index.ts';
import { buildProformaPackage, generateClientOrganizer, renderOrganizerHtml } from '../firm/index.ts';
import { exportBooksXlsx } from '../xlsx/index.ts';
import { sendJson, UI_SECURITY_HEADERS } from './security.ts';
import type { UiWorkspaceSession } from './workspace-state.ts';

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;

const BOOKKEEPING_FORMATS: Readonly<Record<string, ExportFormat>> = {
  qbo: 'qbo-csv',
  xero: 'xero-csv',
  wave: 'wave-csv',
  freshbooks: 'freshbooks-csv',
  iif: 'qbd-iif',
};

function sendDownload(res: ServerResponse, filename: string, contentType: string, body: Buffer | Uint8Array | string): void {
  res.writeHead(HTTP_OK, {
    ...UI_SECURITY_HEADERS,
    'Content-Type': contentType,
    'Content-Disposition': `attachment; filename="${filename}"`,
  });
  res.end(body instanceof Uint8Array && !(body instanceof Buffer) ? Buffer.from(body) : body);
}

function sendOrganizerExport(session: UiWorkspaceSession, books: Books, res: ServerResponse): void {
  const year = new Date().getUTCFullYear();
  const status = books.status();
  const tb = books.trialBalance();
  const proforma = buildProformaPackage({
    clientId: status.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'client',
    clientName: status.name,
    tier: session.activeTier,
    priorYear: year - 1,
    generatedAt: new Date().toISOString(),
    booksHeadHash: status.head.hash,
    accounts: tb.rows.map((r) => ({
      account: r.account,
      name: r.name,
      class: r.class,
      priorBalanceCents: r.balanceCents,
      fsGroup: r.class,
      taxLine: 'Unmapped',
      leadSheetRef: null,
    })),
    payerShells: [],
    recurringAjeTemplates: [],
    carryforwardSchedules: [],
    leadSheets: [],
  });
  const packet = generateClientOrganizer(proforma, { taxYear: year });
  sendDownload(res, 'client-organizer.html', 'text/html; charset=utf-8', renderOrganizerHtml(packet));
}

function sendTaxHandoffExport(session: UiWorkspaceSession, books: Books, res: ServerResponse): void {
  const year = new Date().getUTCFullYear();
  const status = books.status();
  const tb = books.trialBalance();
  const six = buildSixColumnTrialBalance(tb, []);
  const pnl = buildIncomeStatement(tb);
  const bridge = buildBookToTaxBridge(pnl.netIncomeCents, []);
  const out = exportTaxHandoffJson({
    tier: session.activeTier,
    entity: { name: status.name, accountingMethod: 'accrual' },
    taxYear: year,
    generatedAt: new Date().toISOString(),
    booksHeadHash: status.head.hash,
    sixColumnTrialBalance: six,
    bookToTaxBridge: bridge,
    taxLineMappings: [],
    vendor1099Summary: [],
    sourceProvenance: books.sources().map((s) => ({
      source: s.displayNo,
      sha256: s.sha256,
      bytes: s.bytes,
      originalName: s.originalName,
      mediaType: s.mediaType,
    })),
  });
  sendDownload(res, 'tax-handoff.json', out.mimeType, out.content);
}

/** Handles `GET /api/export?format=...` against the active Books SQLite database. */
function dispatchExport(session: UiWorkspaceSession, books: Books, format: string, res: ServerResponse): void {
  if (format === 'xlsx') {
    sendDownload(res, 'sovereign-books.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', exportBooksXlsx(books));
    return;
  }
  if (format === 'tax-handoff') { sendTaxHandoffExport(session, books, res); return; }
  if (format === 'organizer') { sendOrganizerExport(session, books, res); return; }
  const mapped = BOOKKEEPING_FORMATS[format];
  if (mapped === undefined) { sendJson(res, HTTP_BAD_REQUEST, { error: `Unsupported export format: ${format}` }); return; }
  const out = exportBookkeeping({ format: mapped, type: 'coa', dataset: extractBooksExportDataset(books) });
  sendDownload(res, `sovereign-export.${out.extension}`, out.mimeType, out.content);
}

/** Handles `GET /api/export?format=...` against the active Books SQLite database. */
export function handleExportRoute(session: UiWorkspaceSession, format: string, res: ServerResponse): void {
  if (session.activeBooksPath === null) { sendJson(res, HTTP_BAD_REQUEST, { error: 'No active books initialized' }); return; }
  const books = Books.open(session.activeBooksPath);
  try {
    dispatchExport(session, books, format, res);
  } finally {
    books.close();
  }
}
