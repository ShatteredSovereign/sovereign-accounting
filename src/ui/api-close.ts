/**
 * JSON API for Close Workpapers. Dollar strings in, proposals out.
 */
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Books } from '../core/index.ts';
import { resolveStoredPath } from '../core/source-docs.ts';
import { parseDollarOrZero } from '../close/money-input.ts';
import { loadCloseRegister, saveCloseRegister } from '../close/register.ts';
import {
  proposeAssetDepreciation,
  proposeAssetDisposal,
  proposeOpeningBalances,
  saveFixedAsset,
  saveLoanAndProposePayment,
  saveVendorPayment,
  tagProposalClass,
} from '../close/workpapers.ts';
import { readJsonBody, sendJson, UI_SECURITY_HEADERS } from './security.ts';
import type { UiWorkspaceSession } from './workspace-state.ts';

const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;

function strField(data: Record<string, unknown>, key: string, fallback = ''): string {
  const v = data[key];
  return typeof v === 'string' ? v.trim() : fallback;
}

function sendError(res: ServerResponse, err: unknown): void {
  sendJson(res, HTTP_BAD_REQUEST, { error: err instanceof Error ? err.message : String(err) });
}

function requireBooks(session: UiWorkspaceSession, res: ServerResponse): string | null {
  if (session.activeBooksPath !== null) return session.activeBooksPath;
  sendJson(res, HTTP_BAD_REQUEST, { error: 'No active books loaded' });
  return null;
}

async function handleOpening(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const booksPath = requireBooks(session, res);
  if (booksPath === null) return;
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const books = Books.open(booksPath);
  try {
    const rawLines = parsed.data['lines'];
    if (!Array.isArray(rawLines)) { sendJson(res, HTTP_BAD_REQUEST, { error: 'lines must be an array' }); return; }
    const lines = rawLines.map((row) => {
      const rec = row as Record<string, unknown>;
      const cls = strField(rec, 'class', 'A');
      const accountClass: 'A' | 'L' | 'E' | 'R' | 'X' = cls === 'L' || cls === 'E' || cls === 'R' || cls === 'X' ? cls : 'A';
      return {
        account: strField(rec, 'account'),
        name: strField(rec, 'name'),
        dollars: strField(rec, 'dollars'),
        class: accountClass,
      };
    });
    const result = proposeOpeningBalances(books, booksPath, { asOf: strField(parsed.data, 'asOf'), lines });
    sendJson(res, HTTP_CREATED, { ok: true, proposalId: result.proposalId });
  } catch (err) { sendError(res, err); }
  finally { books.close(); }
}

async function handleTakeover(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const booksPath = requireBooks(session, res);
  if (booksPath === null) return;
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  try {
    const register = loadCloseRegister(booksPath);
    register.takeover = {
      asOf: strField(parsed.data, 'asOf'),
      aaaCents: parseDollarOrZero(strField(parsed.data, 'aaa'), 'AAA').toString(),
      aepCents: parseDollarOrZero(strField(parsed.data, 'aep'), 'AE&P').toString(),
      stockBasisCents: parseDollarOrZero(strField(parsed.data, 'stock'), 'stock basis').toString(),
      debtBasisCents: parseDollarOrZero(strField(parsed.data, 'debt'), 'debt basis').toString(),
      notes: strField(parsed.data, 'notes'),
    };
    saveCloseRegister(booksPath, register);
    sendJson(res, HTTP_OK, { ok: true });
  } catch (err) { sendError(res, err); }
}

async function handleAsset(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const booksPath = requireBooks(session, res);
  if (booksPath === null) return;
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  try {
    saveFixedAsset(booksPath, {
      assetId: strField(parsed.data, 'assetId'),
      name: strField(parsed.data, 'name'),
      cost: strField(parsed.data, 'cost'),
      salvage: strField(parsed.data, 'salvage'),
      placedInService: strField(parsed.data, 'placedInService'),
      method: strField(parsed.data, 'method', 'macrs-5yr'),
      usefulLifeYears: Number(strField(parsed.data, 'usefulLifeYears', '5')),
      propertyClass: strField(parsed.data, 'propertyClass'),
    });
    sendJson(res, HTTP_OK, { ok: true });
  } catch (err) { sendError(res, err); }
}

async function handleDepr(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const booksPath = requireBooks(session, res);
  if (booksPath === null) return;
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const books = Books.open(booksPath);
  try {
    const year = session.contextBus.getState().taxYear;
    const proposalId = proposeAssetDepreciation(books, booksPath, strField(parsed.data, 'assetId'), year);
    sendJson(res, HTTP_CREATED, { ok: true, proposalId });
  } catch (err) { sendError(res, err); }
  finally { books.close(); }
}

async function handleDispose(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const booksPath = requireBooks(session, res);
  if (booksPath === null) return;
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const books = Books.open(booksPath);
  try {
    const proposalId = proposeAssetDisposal(books, booksPath, {
      assetId: strField(parsed.data, 'assetId'),
      date: strField(parsed.data, 'date'),
      proceeds: strField(parsed.data, 'proceeds'),
    });
    sendJson(res, HTTP_CREATED, { ok: true, proposalId });
  } catch (err) { sendError(res, err); }
  finally { books.close(); }
}

async function handleLoan(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const booksPath = requireBooks(session, res);
  if (booksPath === null) return;
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const books = Books.open(booksPath);
  try {
    const result = saveLoanAndProposePayment(books, booksPath, {
      loanId: strField(parsed.data, 'loanId'),
      name: strField(parsed.data, 'name'),
      principal: strField(parsed.data, 'principal'),
      rateBps: Number(strField(parsed.data, 'rateBps', '0')),
      termMonths: Number(strField(parsed.data, 'termMonths', '12')),
      startDate: strField(parsed.data, 'startDate'),
      payment: strField(parsed.data, 'payment'),
      liabilityAccount: strField(parsed.data, 'liabilityAccount', '2500'),
      interestAccount: strField(parsed.data, 'interestAccount', '7100'),
      cashAccount: strField(parsed.data, 'cashAccount', '1000'),
    });
    sendJson(res, HTTP_CREATED, { ok: true, proposalId: result.proposalId });
  } catch (err) { sendError(res, err); }
  finally { books.close(); }
}

async function handleVendor(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const booksPath = requireBooks(session, res);
  if (booksPath === null) return;
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  try {
    const formRaw = strField(parsed.data, 'form', '1099-NEC');
    const form = formRaw === '1099-MISC' || formRaw === 'none' ? formRaw : '1099-NEC';
    saveVendorPayment(booksPath, strField(parsed.data, 'vendorId'), strField(parsed.data, 'paid'), form);
    sendJson(res, HTTP_OK, { ok: true });
  } catch (err) { sendError(res, err); }
}

async function handleClass(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const booksPath = requireBooks(session, res);
  if (booksPath === null) return;
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  try {
    tagProposalClass(booksPath, Number(strField(parsed.data, 'proposalId', '0')), strField(parsed.data, 'className'));
    sendJson(res, HTTP_OK, { ok: true });
  } catch (err) { sendError(res, err); }
}

function handleSourcePreview(session: UiWorkspaceSession, res: ServerResponse, sourceNo: string): void {
  const booksPath = requireBooks(session, res);
  if (booksPath === null) return;
  const books = Books.open(booksPath);
  try {
    const source = books.source(sourceNo);
    const full = resolveStoredPath(books.dir, source.storedPath);
    const bytes = readFileSync(full);
    res.writeHead(HTTP_OK, {
      ...UI_SECURITY_HEADERS,
      'Content-Type': source.mediaType || 'application/octet-stream',
      'Content-Disposition': `inline; filename="${source.originalName.replace(/"/g, '')}"`,
    });
    res.end(bytes);
  } catch (err) {
    sendJson(res, HTTP_NOT_FOUND, { error: err instanceof Error ? err.message : String(err) });
  } finally {
    books.close();
  }
}

/** Handles Close Workpapers and source-preview routes. Returns true when handled. */
export async function handleCloseApiRoute(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  searchParams: URLSearchParams,
): Promise<boolean> {
  const key = `${(req.method ?? 'GET').toUpperCase()} ${pathname}`;
  if (key === 'POST /api/close/opening') { await handleOpening(session, req, res); return true; }
  if (key === 'POST /api/close/takeover') { await handleTakeover(session, req, res); return true; }
  if (key === 'POST /api/close/asset') { await handleAsset(session, req, res); return true; }
  if (key === 'POST /api/close/depreciate') { await handleDepr(session, req, res); return true; }
  if (key === 'POST /api/close/dispose') { await handleDispose(session, req, res); return true; }
  if (key === 'POST /api/close/loan') { await handleLoan(session, req, res); return true; }
  if (key === 'POST /api/close/vendor') { await handleVendor(session, req, res); return true; }
  if (key === 'POST /api/close/class') { await handleClass(session, req, res); return true; }
  if (key === 'GET /api/source') { handleSourcePreview(session, res, searchParams.get('id') ?? ''); return true; }
  return false;
}
