/**
 * Live 1-click export download handler for `GET /api/export?format=...`.
 * Streams real engine output (Excel .xlsx, QBO/Xero/Wave/FreshBooks CSV, QBD IIF, Tax Handoff JSON, Organizer HTML).
 */
import type { ServerResponse } from 'node:http';
import { Books } from '../core/index.ts';
import {
  exportBookkeeping,
  exportBooksTaxHandoff,
  extractBooksExportDataset,
  type ExportFormat,
} from '../export/index.ts';
import { buildProformaPackage, generateClientOrganizer, renderOrganizerHtml } from '../firm/index.ts';
import { exportBooksXlsx } from '../xlsx/index.ts';
import { sendJson, UI_SECURITY_HEADERS } from './security.ts';
import type { UiWorkspaceSession } from './workspace-state.ts';

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const MIN_EXPORT_TAX_YEAR = 2000;
const MAX_EXPORT_TAX_YEAR = 2100;

const BOOKKEEPING_FORMATS: Readonly<Record<string, ExportFormat>> = {
  qbo: 'qbo-csv',
  xero: 'xero-csv',
  wave: 'wave-csv',
  freshbooks: 'freshbooks-csv',
  iif: 'qbd-iif',
};

interface DownloadPayload {
  readonly filename: string;
  readonly contentType: string;
  readonly body: Buffer | Uint8Array | string;
  readonly attestationHash?: string;
}

function sendDownload(res: ServerResponse, file: DownloadPayload): void {
  res.writeHead(HTTP_OK, {
    ...UI_SECURITY_HEADERS,
    'Content-Type': file.contentType,
    'Content-Disposition': `attachment; filename="${file.filename}"`,
    ...(file.attestationHash === undefined ? {} : { 'X-Sovereign-Attestation-Hash': file.attestationHash }),
  });
  res.end(file.body instanceof Uint8Array && !(file.body instanceof Buffer) ? Buffer.from(file.body) : file.body);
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
  sendDownload(res, { filename: 'client-organizer.html', contentType: 'text/html; charset=utf-8', body: renderOrganizerHtml(packet) });
}

function resolveExportTaxYear(session: UiWorkspaceSession, taxYearParam?: string | null): number | null {
  if (taxYearParam === undefined || taxYearParam === null || taxYearParam.trim() === '') {
    return session.contextBus.getState().taxYear || new Date().getUTCFullYear();
  }
  const parsed = Number(taxYearParam);
  if (!Number.isInteger(parsed) || parsed < MIN_EXPORT_TAX_YEAR || parsed > MAX_EXPORT_TAX_YEAR) return null;
  return parsed;
}

function sendTaxHandoffExport(session: UiWorkspaceSession, books: Books, res: ServerResponse, taxYearParam?: string | null): void {
  const year = resolveExportTaxYear(session, taxYearParam);
  if (year === null) { sendJson(res, HTTP_BAD_REQUEST, { error: 'Invalid taxYear parameter' }); return; }
  const out = exportBooksTaxHandoff(books, { taxYear: year, tier: session.activeTier });
  const payload = session.lastAttestation
    ? JSON.stringify({ ...JSON.parse(out.content), preFilingAttestation: session.lastAttestation }, null, 2)
    : out.content;
  sendDownload(res, { filename: 'tax-handoff.json', contentType: out.mimeType, body: payload, ...(session.lastAttestation ? { attestationHash: session.lastAttestation.attestationHash } : {}) });
}

/** Handles `GET /api/export?format=...` against the active Books SQLite database. */
function dispatchExport(session: UiWorkspaceSession, books: Books, req: { readonly format: string; readonly taxYearParam?: string | null }, res: ServerResponse): void {
  const { format, taxYearParam } = req;
  if (format === 'xlsx') {
    sendDownload(res, { filename: 'sovereign-books.xlsx', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: exportBooksXlsx(books) });
    return;
  }
  if (format === 'tax-handoff') { sendTaxHandoffExport(session, books, res, taxYearParam); return; }
  if (format === 'organizer') { sendOrganizerExport(session, books, res); return; }
  const mapped = BOOKKEEPING_FORMATS[format];
  if (mapped === undefined) { sendJson(res, HTTP_BAD_REQUEST, { error: `Unsupported export format: ${format}` }); return; }
  const out = exportBookkeeping({ format: mapped, type: 'coa', dataset: extractBooksExportDataset(books) });
  sendDownload(res, { filename: `sovereign-export.${out.extension}`, contentType: out.mimeType, body: out.content });
}

/** Handles `GET /api/export?format=...` against the active Books SQLite database. */
export function handleExportRoute(session: UiWorkspaceSession, format: string, res: ServerResponse, taxYearParam?: string | null): void {
  if (session.activeBooksPath === null) { sendJson(res, HTTP_BAD_REQUEST, { error: 'No active books initialized' }); return; }
  const books = Books.open(session.activeBooksPath);
  try {
    dispatchExport(session, books, { format, taxYearParam: taxYearParam ?? null }, res);
  } finally {
    books.close();
  }
}
