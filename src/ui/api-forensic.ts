/**
 * Loopback JSON API for Forensic GL Cleanup scan and Review Queue AJE staging.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Books } from '../core/books.ts';
import { stageForensicAjeProposals } from '../workpapers/forensic-aje.ts';
import { runForensicScan, type ForensicScanReport } from '../workpapers/forensic-scan.ts';
import { sendJson } from './security.ts';
import type { UiWorkspaceSession } from './workspace-state.ts';

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const DEFAULT_TAX_YEAR = 2026;
const MIN_SESSION_TAX_YEAR = 1900;

function sendError(res: ServerResponse, err: unknown): void {
  sendJson(res, HTTP_BAD_REQUEST, { error: err instanceof Error ? err.message : String(err) });
}

function requireBooks(session: UiWorkspaceSession, res: ServerResponse): string | null {
  if (session.activeBooksPath !== null) return session.activeBooksPath;
  sendJson(res, HTTP_BAD_REQUEST, { error: 'No active books loaded' });
  return null;
}

function serializeReport(report: ForensicScanReport): Record<string, unknown> {
  const encoded = JSON.stringify(report, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));
  return JSON.parse(encoded) as Record<string, unknown>;
}

function firstHuman(books: Books): string {
  const human = books.actors().find((a) => a.kind === 'human');
  return human?.handle ?? 'owner';
}

function sessionYear(session: UiWorkspaceSession, yearRaw: string | null): number {
  if (yearRaw !== null && /^[0-9]{4}$/.test(yearRaw)) return Number(yearRaw);
  const fromSession = session.contextBus.getState().taxYear;
  return Number.isInteger(fromSession) && fromSession >= MIN_SESSION_TAX_YEAR ? fromSession : DEFAULT_TAX_YEAR;
}

function handleScan(session: UiWorkspaceSession, yearRaw: string | null, res: ServerResponse): void {
  const path = requireBooks(session, res);
  if (path === null) return;
  const books = Books.open(path);
  try {
    const taxYear = sessionYear(session, yearRaw);
    sendJson(res, HTTP_OK, { ok: true, report: serializeReport(runForensicScan(books, { taxYear })) });
  } catch (err) {
    sendError(res, err);
  } finally {
    books.close();
  }
}

function handleDraft(session: UiWorkspaceSession, yearRaw: string | null, res: ServerResponse): void {
  const path = requireBooks(session, res);
  if (path === null) return;
  const books = Books.open(path);
  try {
    const report = runForensicScan(books, { taxYear: sessionYear(session, yearRaw) });
    const proposalIds = stageForensicAjeProposals(books, report.ajeProposals, firstHuman(books));
    sendJson(res, HTTP_OK, { ok: true, proposalIds, posted: false, staged: proposalIds.length });
  } catch (err) {
    sendError(res, err);
  } finally {
    books.close();
  }
}

/** Handles `/api/forensic/*` routes. Returns true when handled. */
export function handleForensicApiRoute(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  ctx: { readonly pathname: string; readonly searchParams: URLSearchParams },
): boolean {
  const key = `${(req.method ?? 'GET').toUpperCase()} ${ctx.pathname}`;
  if (key === 'GET /api/forensic/scan') {
    handleScan(session, ctx.searchParams.get('year'), res);
    return true;
  }
  if (key === 'POST /api/forensic/draft-ajes') {
    handleDraft(session, ctx.searchParams.get('year'), res);
    return true;
  }
  return false;
}
