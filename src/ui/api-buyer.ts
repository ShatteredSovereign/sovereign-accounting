/**
 * Buyer workbench API: journal entry, suspense recode queue, and import preview helpers.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Books } from '../core/books.ts';
import { commitMigration } from '../migrations/index.ts';
import { listSuspenseItems, recodeItem, recodeProposalCategory } from '../recode/index.ts';
import { postUiJournalEntry, type JournalFormLine } from './journal.ts';
import { readJsonBody, sendJson } from './security.ts';
import type { UiWorkspaceSession } from './workspace-state.ts';

const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_BAD_REQUEST = 400;

function strField(data: Record<string, unknown>, key: string): string {
  const v = data[key];
  return typeof v === 'string' ? v.trim() : '';
}

function withBooks(session: UiWorkspaceSession, res: ServerResponse, fn: (books: Books) => void): boolean {
  if (session.activeBooksPath === null) {
    sendJson(res, HTTP_BAD_REQUEST, { error: 'No active books initialized' });
    return true;
  }
  const books = Books.open(session.activeBooksPath);
  try {
    fn(books);
  } catch (err) {
    sendJson(res, HTTP_BAD_REQUEST, { error: err instanceof Error ? err.message : String(err) });
  } finally {
    books.close();
  }
  return true;
}

function parseLines(raw: unknown): JournalFormLine[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => {
    const rec = item !== null && typeof item === 'object' ? item as Record<string, unknown> : {};
    return { account: strField(rec, 'account'), debit: strField(rec, 'debit'), credit: strField(rec, 'credit') };
  });
}

async function handleJournal(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  withBooks(session, res, (books) => {
    const posted = postUiJournalEntry(books, {
      date: strField(parsed.data, 'date'),
      memo: strField(parsed.data, 'memo') || 'Manual journal entry',
      citation: strField(parsed.data, 'citation'),
      lines: parseLines(parsed.data['lines']),
    });
    const tb = books.trialBalance();
    sendJson(res, HTTP_CREATED, {
      ok: true,
      ...posted,
      trialBalance: {
        balanced: tb.balanced,
        totalDebitCents: tb.totalDebitCents.toString(),
        totalCreditCents: tb.totalCreditCents.toString(),
        rows: tb.rows.map((r) => ({
          account: r.account,
          name: r.name,
          class: r.class,
          balanceCents: r.balanceCents.toString(),
        })),
      },
    });
  });
}

function handleRecodeQueue(session: UiWorkspaceSession, res: ServerResponse): void {
  withBooks(session, res, (books) => {
    sendJson(res, HTTP_OK, { items: listSuspenseItems(books), accounts: books.accounts() });
  });
}

async function handleRecode(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  withBooks(session, res, (books) => {
    const kind = strField(parsed.data, 'kind') === 'entry' ? 'entry' : 'proposal';
    const id = Number(parsed.data['id']);
    const actor = books.actors().find((a) => a.kind === 'human')?.handle ?? 'owner';
    const result = recodeItem(books, { kind, id, targetAccount: strField(parsed.data, 'account'), by: actor });
    sendJson(res, HTTP_OK, { ok: true, result, remaining: listSuspenseItems(books) });
  });
}

/** True when CSV text looks like a trial balance rather than a bank statement. */
export function looksLikeTrialBalanceCsv(text: string): boolean {
  const header = (text.split(/\r?\n/, 1)[0] ?? '').toLowerCase();
  return header.includes('debit') && header.includes('credit') && !header.includes('date');
}

/** Imports a prior-year trial balance CSV through the migration pipeline. */
export function importTrialBalanceCsv(books: Books, csv: string, actor: string, booksPath: string): { importedCount: number; accountsCreated: number } {
  const report = commitMigration(books, 'trial-balance', csv, { booksPath, actor, openingDate: '2026-01-01' });
  return { importedCount: report.importedCount, accountsCreated: report.accountsCreated };
}

/** True when an uploaded CSV should go through the trial-balance migration path. */
export function shouldImportTrialBalance(kind: string, filename: string, csvText: string): boolean {
  if (kind === 'trial-balance') return true;
  return kind === 'auto' && filename.toLowerCase().endsWith('.csv') && looksLikeTrialBalanceCsv(csvText);
}

/** Dispatches buyer workbench routes. Returns true when handled. */
export async function handleBuyerApiRoute(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
): Promise<boolean> {
  const key = `${(req.method ?? 'GET').toUpperCase()} ${pathname}`;
  if (key === 'POST /api/journal') { await handleJournal(session, req, res); return true; }
  if (key === 'GET /api/recode/queue') { handleRecodeQueue(session, res); return true; }
  if (key === 'POST /api/recode') { await handleRecode(session, req, res); return true; }
  if (key === 'POST /api/proposals/category') { await handleProposalCategory(session, req, res); return true; }
  return false;
}

async function handleProposalCategory(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  withBooks(session, res, (books) => {
    const actor = books.actors().find((a) => a.kind === 'human')?.handle ?? 'owner';
    const result = recodeProposalCategory(books, {
      proposalId: Number(parsed.data['proposalId']),
      targetAccount: strField(parsed.data, 'account'),
      by: actor,
    });
    sendJson(res, HTTP_OK, { ok: true, result });
  });
}
