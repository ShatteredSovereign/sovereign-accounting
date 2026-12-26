/**
 * Loopback `sa ui` JSON API routes for Multi-Book Policy Lenses & FP&A Covenant Modeling.
 * Routes: GET /api/multibook/compare, POST /api/multibook/adjustment, POST /api/multibook/covenant.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Books } from '../core/books.ts';
import { ClientKnowledgeGraph } from '../kg/workspace.ts';
import {
  MultiBookStore,
  computeLensComparison,
  parseStrictCents,
  recordLensDecisionToKg,
  resolvePolicyLenses,
  simulateFpaScenario,
  type CovenantMetricResult,
  type CovenantThresholds,
  type FpaElectionKind,
  type FpaScenarioResult,
  type LensAdjustmentKind,
  type LensComparison,
} from '../multibook/index.ts';
import { handleAssuranceApiRoute } from './api-assurance.ts';
import { readJsonBody, sendJson } from './security.ts';
import type { UiWorkspaceSession } from './workspace-state.ts';

const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_BAD_REQUEST = 400;

function strField(data: Record<string, unknown>, key: string, fallback = ''): string {
  const v = data[key];
  return typeof v === 'string' ? v.trim() : fallback;
}

function sendError(res: ServerResponse, err: unknown): void {
  sendJson(res, HTTP_BAD_REQUEST, { error: err instanceof Error ? err.message : String(err) });
}

function requireActiveBooks(session: UiWorkspaceSession, res: ServerResponse): string | null {
  if (session.activeBooksPath !== null) return session.activeBooksPath;
  sendJson(res, HTTP_BAD_REQUEST, { error: 'No active books loaded' });
  return null;
}

function serializeComparison(cmp: LensComparison): Record<string, unknown> {
  return {
    period: cmp.period,
    baseLensId: cmp.baseLensId,
    projections: cmp.projections.map((p) => ({
      lensId: p.lens.id,
      name: p.lens.name,
      version: p.lens.version,
      isCustom: p.lens.isCustom,
      policyHash: p.policyHash,
      balanced: p.trialBalance.balanced,
      netIncomeCents: p.incomeStatement.netIncomeCents.toString(),
      totalAssetsCents: p.balanceSheet.totalAssetsCents.toString(),
      totalLiabilitiesCents: p.balanceSheet.totalLiabilitiesCents.toString(),
      totalEquityCents: p.balanceSheet.totalEquityCents.toString(),
      adjustmentsCount: p.adjustmentsApplied.length,
    })),
    deltas: cmp.deltas.map((d) => ({
      targetLensId: d.targetLensId,
      rows: d.rows.map((r) => ({
        account: r.account,
        name: r.name,
        baseBalanceCents: r.baseBalanceCents.toString(),
        targetBalanceCents: r.targetBalanceCents.toString(),
        deltaCents: r.deltaCents.toString(),
        causedByAdjustmentIds: r.causedByAdjustmentIds,
      })),
    })),
    bookToTaxBridge: cmp.bookToTaxBridge === null ? null : {
      bookNetIncomeCents: cmp.bookToTaxBridge.bookNetIncomeCents.toString(),
      totalPermanentCents: cmp.bookToTaxBridge.totalPermanentCents.toString(),
      totalTemporaryCents: cmp.bookToTaxBridge.totalTemporaryCents.toString(),
      taxableIncomeCents: cmp.bookToTaxBridge.taxableIncomeCents.toString(),
    },
  };
}

function parseCovenantInput(raw: unknown): CovenantThresholds {
  const cov = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const out: {
    minDscrBps?: number;
    maxLeverageBps?: number;
    minCurrentRatioBps?: number;
    minNetWorthCents?: bigint;
  } = {};
  if (typeof cov['minDscrBps'] === 'number') out.minDscrBps = cov['minDscrBps'];
  if (typeof cov['maxLeverageBps'] === 'number') out.maxLeverageBps = cov['maxLeverageBps'];
  if (typeof cov['minCurrentRatioBps'] === 'number') out.minCurrentRatioBps = cov['minCurrentRatioBps'];
  if (cov['minNetWorthCents'] !== undefined) {
    out.minNetWorthCents = parseStrictCents(cov['minNetWorthCents'], 'minNetWorthCents');
  }
  return out;
}

function serializeMetric(m: CovenantMetricResult): Record<string, unknown> {
  return {
    metric: m.metric,
    actualBps: m.actualBps,
    thresholdBps: m.thresholdBps,
    status: m.status,
    ...(m.headroomBps !== undefined ? { headroomBps: m.headroomBps } : {}),
    ...(m.actualCents !== undefined ? { actualCents: m.actualCents.toString() } : {}),
    ...(m.thresholdCents !== undefined ? { thresholdCents: m.thresholdCents.toString() } : {}),
    ...(m.headroomCents !== undefined ? { headroomCents: m.headroomCents.toString() } : {}),
  };
}

function serializeCovenantResult(r: FpaScenarioResult): Record<string, unknown> {
  return {
    scenarioId: r.scenarioId,
    name: r.name,
    netIncomeCents: r.netIncomeCents.toString(),
    ebitdaCents: r.ebitdaCents.toString(),
    netWorthCents: r.netWorthCents.toString(),
    dscrBps: r.dscrBps,
    leverageBps: r.leverageBps,
    currentRatioBps: r.currentRatioBps,
    anyBreach: r.anyBreach,
    metrics: r.metrics.map(serializeMetric),
  };
}

function handleGetCompare(session: UiWorkspaceSession, searchParams: URLSearchParams, res: ServerResponse): void {
  const booksPath = requireActiveBooks(session, res);
  if (booksPath === null) return;
  const asOf = searchParams.get('asOf') ?? null;
  const lensIds = (searchParams.get('lenses') ?? 'book,tax,bank_covenant').split(',').map((s) => s.trim()).filter(Boolean);
  const books = Books.open(booksPath);
  const store = MultiBookStore.open(booksPath);
  try {
    const lenses = resolvePolicyLenses(lensIds, store.listCustomLenses());
    sendJson(res, HTTP_OK, serializeComparison(computeLensComparison(books, lenses, asOf, store.listAdjustments())));
  } catch (err) {
    sendError(res, err);
  } finally {
    store.close();
    books.close();
  }
}

function parseTaxDiffKind(raw: unknown): 'permanent' | 'temporary' | undefined {
  return raw === 'permanent' || raw === 'temporary' ? raw : undefined;
}

async function handlePostAdjustment(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const booksPath = requireActiveBooks(session, res);
  if (booksPath === null) return;
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const d = parsed.data;
  const store = MultiBookStore.open(booksPath);
  const kg = ClientKnowledgeGraph.open(booksPath);
  try {
    const diffKind = parseTaxDiffKind(d['taxDiffKind']);
    const adj = store.addAdjustment({
      lensId: strField(d, 'lensId', 'tax'),
      kind: strField(d, 'kind', 'book_to_tax') as LensAdjustmentKind,
      debitAccount: strField(d, 'debitAccount'),
      creditAccount: strField(d, 'creditAccount'),
      amountCents: parseStrictCents(d['amountCents'], 'amountCents'),
      rationale: strField(d, 'rationale'),
      effectiveDate: strField(d, 'effectiveDate', new Date().toISOString().slice(0, 10)),
      authorityRef: strField(d, 'authorityRef', 'IRC-M1'),
      reversible: d['reversible'] !== false,
      ...(diffKind !== undefined ? { taxDiffKind: diffKind } : {}),
    });
    recordLensDecisionToKg(kg, adj, strField(d, 'actor', 'cpa'));
    sendJson(res, HTTP_CREATED, { adjustment: { ...adj, amountCents: adj.amountCents.toString() } });
  } catch (err) {
    sendError(res, err);
  } finally {
    kg.close();
    store.close();
  }
}

async function handlePostCovenant(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const booksPath = requireActiveBooks(session, res);
  if (booksPath === null) return;
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const d = parsed.data;
  const books = Books.open(booksPath);
  try {
    const result = simulateFpaScenario(books, {
      id: strField(d, 'id', 'ui-sim'),
      name: strField(d, 'name', 'UI Covenant Scenario'),
      electionKind: strField(d, 'electionKind', 'de_minimis_safe_harbor') as FpaElectionKind,
      adjustments: [],
      annualDebtServiceCents: parseStrictCents(d['annualDebtServiceCents'] ?? '1000000', 'annualDebtServiceCents'),
      totalDebtCents: parseStrictCents(d['totalDebtCents'] ?? '5000000', 'totalDebtCents'),
      ebitdaAddbacksCents: parseStrictCents(d['ebitdaAddbacksCents'] ?? '0', 'ebitdaAddbacksCents'),
      covenants: parseCovenantInput(d['covenants']),
    });
    sendJson(res, HTTP_OK, serializeCovenantResult(result));
  } catch (err) {
    sendError(res, err);
  } finally {
    books.close();
  }
}

/** Handles `/api/multibook/*` routes. Returns true when handled. */
export async function handleMultiBookApiRoute(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  ctx: { readonly pathname: string; readonly searchParams: URLSearchParams },
): Promise<boolean> {
  const key = `${(req.method ?? 'GET').toUpperCase()} ${ctx.pathname}`;
  if (key === 'GET /api/multibook/compare') { handleGetCompare(session, ctx.searchParams, res); return true; }
  if (key === 'POST /api/multibook/adjustment') { await handlePostAdjustment(session, req, res); return true; }
  if (key === 'POST /api/multibook/covenant') { await handlePostCovenant(session, req, res); return true; }
  return handleAssuranceApiRoute(session, req, res, ctx);
}
