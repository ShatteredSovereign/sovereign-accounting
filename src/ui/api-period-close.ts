/**
 * Loopback JSON API for Period Close review, lock, reopen, and exception CSV.
 * Also dispatches forensic scan routes so the screen API module stays within
 * the local-import fan-out budget. Lock and reopen stay human-only and refuse
 * empty reason memos.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Books } from '../core/books.ts';
import { fail } from '../core/errors.ts';
import { buildPeriodCloseReview, periodCloseReviewCsv } from '../workpapers/period-close-review.ts';
import { activeSeatFromSession } from './api-acl.ts';
import { handleCloseApiRoute } from './api-close.ts';
import { handleForensicApiRoute } from './api-forensic.ts';
import { logUiServerError, type UiDebugLogger } from './debug-log.ts';
import { httpErrorMessage, readJsonBody, sendJson, sendText, shouldLogServerError } from './security.ts';
import type { UiWorkspaceSession } from './workspace-state.ts';

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const PERIOD_CLOSE_FAILED = 'Period close request failed';

interface PeriodCloseApiCtx {
  readonly pathname: string;
  readonly searchParams: URLSearchParams;
  readonly debugLogger?: UiDebugLogger | null;
}

function loggerOf(ctx: PeriodCloseApiCtx): UiDebugLogger | null {
  return ctx.debugLogger ?? null;
}

function sendError(res: ServerResponse, err: unknown, debugLogger: UiDebugLogger | null): void {
  if (shouldLogServerError(err)) logUiServerError(debugLogger, err);
  sendJson(res, HTTP_BAD_REQUEST, { error: httpErrorMessage(err, PERIOD_CLOSE_FAILED) });
}

function requireBooks(session: UiWorkspaceSession, res: ServerResponse): string | null {
  if (session.activeBooksPath !== null) return session.activeBooksPath;
  sendJson(res, HTTP_BAD_REQUEST, { error: 'No active books loaded' });
  return null;
}

function strField(data: Record<string, unknown>, key: string): string {
  const value = data[key];
  return typeof value === 'string' ? value.trim() : '';
}

function firstHuman(books: Books): string {
  const human = books.actors().find((actor) => actor.kind === 'human');
  if (human !== undefined) return human.handle;
  fail('NOT_ALLOWED', 'period close needs a human actor on the books');
}

function serializeReview(review: ReturnType<typeof buildPeriodCloseReview>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(review)) as Record<string, unknown>;
}

function reviewForThrough(books: Books, throughRaw: string | null): ReturnType<typeof buildPeriodCloseReview> {
  return buildPeriodCloseReview(books, throughRaw === null || throughRaw === '' ? {} : { throughDate: throughRaw });
}

function handleReview(
  session: UiWorkspaceSession,
  throughRaw: string | null,
  res: ServerResponse,
  debugLogger: UiDebugLogger | null,
): void {
  const path = requireBooks(session, res);
  if (path === null) return;
  const books = Books.open(path);
  try {
    sendJson(res, HTTP_OK, { ok: true, review: serializeReview(reviewForThrough(books, throughRaw)) });
  } catch (err) {
    sendError(res, err, debugLogger);
  } finally {
    books.close();
  }
}

function handleCsv(
  session: UiWorkspaceSession,
  throughRaw: string | null,
  res: ServerResponse,
  debugLogger: UiDebugLogger | null,
): void {
  const path = requireBooks(session, res);
  if (path === null) return;
  const books = Books.open(path);
  try {
    sendText(res, HTTP_OK, 'text/csv; charset=utf-8', periodCloseReviewCsv(reviewForThrough(books, throughRaw)));
  } catch (err) {
    sendError(res, err, debugLogger);
  } finally {
    books.close();
  }
}

function acknowledgeRequired(blockerCount: number, acknowledged: unknown): void {
  if (blockerCount === 0) return;
  if (acknowledged === true) return;
  fail('NOT_ALLOWED', 'review the close blockers and acknowledge them before locking');
}

async function handleLock(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  debugLogger: UiDebugLogger | null,
): Promise<void> {
  const path = requireBooks(session, res);
  if (path === null) return;
  const parsed = await readJsonBody(req);
  if (!parsed.ok) {
    sendJson(res, parsed.status, { error: parsed.error });
    return;
  }
  const books = Books.open(path);
  try {
    const throughDate = strField(parsed.data, 'throughDate');
    const reason = strField(parsed.data, 'reason');
    if (throughDate === '' || reason === '') fail('INVALID_INPUT', 'lock needs a through-date and a reason memo');
    const review = buildPeriodCloseReview(books, { throughDate });
    acknowledgeRequired(review.blockerCount, parsed.data['acknowledgeExceptions']);
    const seat = activeSeatFromSession(session);
    const actor = strField(parsed.data, 'as') || firstHuman(books);
    const state = books.closePeriod({ throughDate, reason, seatId: seat.seatId }, actor);
    sendJson(res, HTTP_OK, { ok: true, closedThrough: state.closedThrough, history: state.history });
  } catch (err) {
    sendError(res, err, debugLogger);
  } finally {
    books.close();
  }
}

async function handleReopen(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  debugLogger: UiDebugLogger | null,
): Promise<void> {
  const path = requireBooks(session, res);
  if (path === null) return;
  const parsed = await readJsonBody(req);
  if (!parsed.ok) {
    sendJson(res, parsed.status, { error: parsed.error });
    return;
  }
  const books = Books.open(path);
  try {
    const reason = strField(parsed.data, 'reason');
    if (reason === '') fail('INVALID_INPUT', 'reopen needs a reason memo');
    const rawThrough = strField(parsed.data, 'newClosedThrough');
    const newClosedThrough = rawThrough === '' ? null : rawThrough;
    const seat = activeSeatFromSession(session);
    const actor = strField(parsed.data, 'as') || firstHuman(books);
    const state = books.reopenPeriod({ newClosedThrough, reason, seatId: seat.seatId }, actor);
    sendJson(res, HTTP_OK, { ok: true, closedThrough: state.closedThrough, history: state.history });
  } catch (err) {
    sendError(res, err, debugLogger);
  } finally {
    books.close();
  }
}

/** Handles forensic scan routes and `/api/period-close/*` routes. Returns true when handled. */
export async function handleCloseReviewApiRoute(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  ctx: PeriodCloseApiCtx,
): Promise<boolean> {
  if (handleForensicApiRoute(session, req, res, ctx)) return true;
  if (await handleCloseApiRoute(session, req, res, ctx)) return true;
  return handlePeriodCloseApiRoute(session, req, res, ctx);
}

/** Handles `/api/period-close/*` routes. Returns true when handled. */
export async function handlePeriodCloseApiRoute(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  ctx: PeriodCloseApiCtx,
): Promise<boolean> {
  const key = `${(req.method ?? 'GET').toUpperCase()} ${ctx.pathname}`;
  const debugLogger = loggerOf(ctx);
  if (key === 'GET /api/period-close/review') {
    handleReview(session, ctx.searchParams.get('through'), res, debugLogger);
    return true;
  }
  if (key === 'GET /api/period-close/exceptions.csv') {
    handleCsv(session, ctx.searchParams.get('through'), res, debugLogger);
    return true;
  }
  if (key === 'POST /api/period-close/lock') {
    await handleLock(session, req, res, debugLogger);
    return true;
  }
  if (key === 'POST /api/period-close/reopen') {
    await handleReopen(session, req, res, debugLogger);
    return true;
  }
  return false;
}
