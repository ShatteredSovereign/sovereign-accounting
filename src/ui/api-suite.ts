/**
 * Live JSON API routes for Sovereign Suite integration inside `sa ui`:
 * - POST /api/ingest/universal (drop-anything CSV/OFX/PDF/OOXML/Legacy Office)
 * - GET  /api/binder/search?q=... (hybrid BM25 + exact-phrase binder search)
 * - GET  /api/suite/status (status of all 8 integrated Sovereign suite modules)
 * - GET  /api/tax/handoff (1-click sealed TaxHandoff + TXF/Schedule C/8949 preview)
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { Books } from '../core/index.ts';
import { ClientKnowledgeGraph } from '../kg/index.ts';
import {
  ensureBankFeedSource,
  importBankFeedTransactions,
  ingestUniversalFile,
  type BankFeedSourceKind,
  type BankFeedTransaction,
} from '../intake/index.ts';
import {
  buildBooksBinderIndex,
  buildTaxExportBridge,
  probeSuiteStatus,
  type SuiteBankTransaction,
} from '../suite/index.ts';
import type { UiDebugLogger } from './debug-log.ts';
import { handleOnboardingHelpApiRoute } from './api-onboarding-help.ts';
import { handleRound6ApiRoute } from './api-round6.ts';
import { handleSigningApiRoute } from './api-signing.ts';
import { readJsonBody, sendJson } from './security.ts';
import type { UiWorkspaceSession } from './workspace-state.ts';

const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_BAD_REQUEST = 400;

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

function sourceKindOf(kind: string): BankFeedSourceKind {
  if (kind === 'ofx' || kind === 'qfx' || kind === 'qbo' || kind === 'csv') return kind;
  return 'csv';
}

function toBankFeedRows(
  txs: readonly SuiteBankTransaction[],
  accountKey: string,
  kind: string,
): BankFeedTransaction[] {
  return txs.map((tx) => ({
    accountKey,
    postedDate: tx.date,
    amountCents: tx.amountCents,
    payeeOrMemo: tx.description,
    externalId: tx.externalId ?? '',
    sourceKind: sourceKindOf(kind),
  }));
}

function formatIngestResponse(
  sourceNo: string,
  result: Awaited<ReturnType<typeof ingestUniversalFile>>,
  proposalCount: number,
): Record<string, unknown> {
  return {
    sourceNo,
    kind: result.kind,
    extractorId: result.extractorId,
    delegated: result.delegated,
    sha256: result.sniff.sha256,
    fidelityScore: result.fidelityScore,
    reviewTier: result.reviewTier,
    reviewFlags: result.reviewFlags,
    flagged: result.flagged,
    proposalCount,
    tableCount: result.tables.length,
    pdfBalanced: result.pdfStatement?.balanced ?? null,
  };
}

function recordSessionBinderDoc(
  session: UiWorkspaceSession,
  doc: UiWorkspaceSession['binderDocs'][number],
  by: string,
): void {
  session.binderDocs.push(doc);
  const kg = ClientKnowledgeGraph.open(session.activeBooksPath as string);
  try {
    kg.recordBinderDocument(doc, by);
  } finally {
    kg.close();
  }
}

function proposeUniversalBankRows(
  session: UiWorkspaceSession,
  books: Books,
  input: {
    readonly result: Awaited<ReturnType<typeof ingestUniversalFile>>;
    readonly bankAcct: string;
    readonly by: string;
    readonly sourceNo: string;
  },
): number[] {
  const imported = importBankFeedTransactions(
    toBankFeedRows(input.result.bankTransactions, input.bankAcct, input.result.kind),
    {
      books,
      booksPath: session.activeBooksPath as string,
      actor: input.by,
      bankAccount: input.bankAcct,
      sourceNo: input.sourceNo,
    },
  );
  const proposalIds = [...imported.proposalIds];
  if (proposalIds.length > 0) {
    session.lastImportBatchId = imported.batchId;
    session.lastImportProposalIds = proposalIds;
  }
  return proposalIds;
}

async function persistUniversalIngest(
  session: UiWorkspaceSession,
  input: { readonly filename: string; readonly bytes: Uint8Array; readonly bankAcct: string },
  debugLogger: UiDebugLogger | null,
): Promise<Record<string, unknown>> {
  const result = await ingestUniversalFile(input.bytes, input.filename);
  const books = Books.open(session.activeBooksPath as string);
  try {
    const by = firstHumanActor(books);
    const tmpDir = mkdtempSync(join(session.rootDir, '.sa-suite-'));
    const tmpFile = join(tmpDir, result.sniff.filename);
    let sourceNo: string;
    try {
      writeFileSync(tmpFile, input.bytes);
      sourceNo = ensureBankFeedSource(books, tmpFile, by);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
    const proposalIds = proposeUniversalBankRows(session, books, {
      result, bankAcct: input.bankAcct, by, sourceNo,
    });
    recordSessionBinderDoc(session, {
      docId: `source:${sourceNo}`,
      sourceFile: result.sniff.filename,
      sha256: result.sniff.sha256,
      pageOrSheet: result.kind,
      kind: result.kind,
      text: result.sanitizedText,
    }, by);
    debugLogger?.record('file_import', {
      filename: result.sniff.filename,
      kind: result.kind,
      fidelityScore: result.fidelityScore,
      proposals: proposalIds.length,
    });
    return formatIngestResponse(sourceNo, result, proposalIds.length);
  } finally {
    books.close();
  }
}

async function handleUniversalIngest(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  debugLogger: UiDebugLogger | null,
): Promise<void> {
  if (session.activeBooksPath === null) {
    sendJson(res, HTTP_BAD_REQUEST, { error: 'No active books loaded' });
    return;
  }
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const b64 = strField(parsed.data, 'contentBase64');
  if (b64 === '') { sendJson(res, HTTP_BAD_REQUEST, { error: 'contentBase64 is required' }); return; }
  try {
    const payload = await persistUniversalIngest(
      session,
      {
        filename: strField(parsed.data, 'filename', 'upload.bin'),
        bytes: new Uint8Array(Buffer.from(b64, 'base64')),
        bankAcct: strField(parsed.data, 'bankAccount', '1000'),
      },
      debugLogger,
    );
    sendJson(res, HTTP_CREATED, payload);
  } catch (err) {
    sendJson(res, HTTP_BAD_REQUEST, { error: err instanceof Error ? err.message : String(err) });
  }
}

function handleBinderSearch(
  session: UiWorkspaceSession,
  searchParams: URLSearchParams,
  res: ServerResponse,
): void {
  if (session.activeBooksPath === null) {
    sendJson(res, HTTP_BAD_REQUEST, { error: 'No active books loaded' });
    return;
  }
  const query = (searchParams.get('q') ?? '').trim();
  const books = Books.open(session.activeBooksPath);
  try {
    const index = buildBooksBinderIndex(books, session.binderDocs);
    const hits = index.search(query);
    sendJson(res, HTTP_OK, { query, totalHits: hits.length, hits });
  } finally {
    books.close();
  }
}

async function handleTaxHandoff(session: UiWorkspaceSession, res: ServerResponse): Promise<void> {
  if (session.activeBooksPath === null) {
    sendJson(res, HTTP_BAD_REQUEST, { error: 'No active books loaded' });
    return;
  }
  const books = Books.open(session.activeBooksPath);
  try {
    const bridge = await buildTaxExportBridge(books);
    sendJson(res, HTTP_OK, {
      schemaVersion: bridge.schemaVersion,
      sealSha256: bridge.sealSha256,
      taxYear: bridge.taxYear,
      entityName: bridge.entityName,
      delegated: bridge.delegated,
      availableAdapters: bridge.availableAdapters,
      txfPreview: bridge.txfPreview,
      scheduleCSummary: bridge.scheduleCSummary,
      form8949Summary: bridge.form8949Summary,
    });
  } finally {
    books.close();
  }
}

/** Handles Sovereign suite API routes under `/api/*`. Returns true if handled. */
export async function handleSuiteApiRoute(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  route: {
    readonly pathname: string;
    readonly searchParams: URLSearchParams;
    readonly debugLogger: UiDebugLogger | null;
  },
): Promise<boolean> {
  const key = `${(req.method ?? 'GET').toUpperCase()} ${route.pathname}`;
  if (key === 'POST /api/ingest/universal') {
    await handleUniversalIngest(session, req, res, route.debugLogger);
    return true;
  }
  if (key === 'GET /api/binder/search') {
    handleBinderSearch(session, route.searchParams, res);
    return true;
  }
  if (key === 'GET /api/suite/status') {
    const packages = await probeSuiteStatus();
    sendJson(res, HTTP_OK, { packages });
    return true;
  }
  if (key === 'GET /api/tax/handoff') {
    await handleTaxHandoff(session, res);
    return true;
  }
  if (await handleSigningApiRoute(session, req, res, route.pathname)) return true;
  if (await handleRound6ApiRoute(session, req, res, route)) return true;
  return handleOnboardingHelpApiRoute(session, req, res, route);
}
