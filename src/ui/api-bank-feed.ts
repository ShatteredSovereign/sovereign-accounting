/**
 * Local UI JSON API for SimpleFIN BYO-Token claim/sync.
 * Responses never echo the Setup Token, Access URL, or Basic-Auth credentials.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Books } from '../core/books.ts';
import {
  defaultSimpleFinSyncWindow,
  ensureBankFeedSource,
  importBankFeedTransactions,
  writeSimpleFinSnapshot,
} from '../intake/bank-feed/import.ts';
import { safeBankFeedErrorMessage } from '../intake/bank-feed/redact.ts';
import { claimSimpleFinSetupToken, syncSimpleFinTransactions } from '../intake/simplefin/client.ts';
import type { SimpleFinNetworkPolicy } from '../intake/bank-feed/types.ts';
import { hasSimpleFinAccessUrl, simpleFinClaimedAt } from '../intake/simplefin/store.ts';
import { readJsonBody, sendJson } from './security.ts';
import type { UiWorkspaceSession } from './workspace-state.ts';

const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_BAD_REQUEST = 400;

function strField(data: Record<string, unknown>, key: string): string {
  const v = data[key];
  return typeof v === 'string' ? v.trim() : '';
}

function firstHumanActor(books: Books): string {
  const human = books.actors().find((a) => a.kind === 'human');
  if (human !== undefined) return human.handle;
  books.addActor({ handle: 'owner', kind: 'human', displayName: 'Owner' }, 'system');
  return 'owner';
}

function requireBooks(session: UiWorkspaceSession, res: ServerResponse): string | null {
  if (session.activeBooksPath === null) {
    sendJson(res, HTTP_BAD_REQUEST, { error: 'No active books initialized' });
    return null;
  }
  return session.activeBooksPath;
}

function simpleFinPolicyOf(session: UiWorkspaceSession): SimpleFinNetworkPolicy {
  return session.simpleFinAllowLoopback ? { allowLoopbackForTests: true } : {};
}

function handleStatus(session: UiWorkspaceSession, res: ServerResponse): void {
  const booksPath = requireBooks(session, res);
  if (booksPath === null) return;
  sendJson(res, HTTP_OK, {
    claimed: hasSimpleFinAccessUrl(booksPath),
    claimedAt: simpleFinClaimedAt(booksPath),
  });
}

async function handleClaim(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const booksPath = requireBooks(session, res);
  if (booksPath === null) return;
  const parsed = await readJsonBody(req);
  if (!parsed.ok) {
    sendJson(res, parsed.status, { error: parsed.error });
    return;
  }
  const setupToken = strField(parsed.data, 'setupToken');
  if (setupToken === '') {
    sendJson(res, HTTP_BAD_REQUEST, { error: 'setupToken is required' });
    return;
  }
  try {
    const result = await claimSimpleFinSetupToken(booksPath, setupToken, simpleFinPolicyOf(session));
    sendJson(res, HTTP_CREATED, { claimed: true, claimedAt: result.claimedAt });
  } catch (err) {
    sendJson(res, HTTP_BAD_REQUEST, { error: safeBankFeedErrorMessage(err) });
  }
}

async function handleSync(session: UiWorkspaceSession, res: ServerResponse): Promise<void> {
  const booksPath = requireBooks(session, res);
  if (booksPath === null) return;
  const books = Books.open(booksPath);
  try {
    const actor = firstHumanActor(books);
    const synced = await syncSimpleFinTransactions(booksPath, defaultSimpleFinSyncWindow(), simpleFinPolicyOf(session));
    const result = importBankFeedTransactions(synced.transactions, {
      books,
      booksPath,
      actor,
      bankAccount: '1000',
      sourceNo: ensureBankFeedSource(books, writeSimpleFinSnapshot(synced.payload), actor),
    });
    session.lastImportBatchId = result.batchId;
    session.lastImportProposalIds = [...result.proposalIds];
    sendJson(res, HTTP_OK, {
      importedCount: result.importedCount,
      skippedDuplicateCount: result.skippedDuplicateCount,
      batchId: result.batchId,
    });
  } catch (err) {
    sendJson(res, HTTP_BAD_REQUEST, { error: safeBankFeedErrorMessage(err) });
  } finally {
    books.close();
  }
}

/** Handles `/api/bank/simplefin/*` routes. Returns true when handled. */
export async function handleBankFeedApiRoute(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
): Promise<boolean> {
  const method = (req.method ?? 'GET').toUpperCase();
  if (method === 'GET' && pathname === '/api/bank/simplefin/status') {
    handleStatus(session, res);
    return true;
  }
  if (method === 'POST' && pathname === '/api/bank/simplefin/claim') {
    await handleClaim(session, req, res);
    return true;
  }
  if (method === 'POST' && pathname === '/api/bank/simplefin/sync') {
    await handleSync(session, res);
    return true;
  }
  return false;
}
