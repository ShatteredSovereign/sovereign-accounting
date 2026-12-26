/**
 * Loopback `sa ui` JSON API routes for Real-World CPA Schedules and Job & Cost Accounting.
 * Routes:
 * - GET /api/schedules/summary
 * - POST /api/schedules/run
 * - GET /api/costing/summary
 * - POST /api/costing/job
 * - POST /api/costing/import-time-billing
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  CostingStore,
  importTimeBillingHandoff,
  type CostJobKind,
  type CostJobStatus,
} from '../costing/index.ts';
import {
  computeAsc842LeaseSchedule,
  computeAssetDisposal,
  computeInventoryCogs,
  computeLoanAmortization,
  computeMerchantGrossUp,
  computeRetainedEarningsTieOut,
  computeScorpBasis,
  evaluateForm8275Triggers,
  evaluateSalesTaxNexus,
  parseCentsInput,
  type LeaseClassification,
  type MerchantPayoutRow,
  type MerchantProvider,
  type TaxAuthorityLevel,
} from '../schedules/index.ts';
import type { UiDebugLogger } from './debug-log.ts';
import { handlePayrollMigrationsApiRoute } from './api-payroll-migrations.ts';
import { readJsonBody, sendJson } from './security.ts';
import type { UiWorkspaceSession } from './workspace-state.ts';

const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_BAD_REQUEST = 400;
const DEFAULT_PRIOR_YEAR = 2025;
const DEFAULT_CURRENT_YEAR = 2026;
const DEFAULT_TERM_MONTHS = 12;
const DEFAULT_DISCOUNT_RATE_BPS = 500;

function strField(data: Record<string, unknown>, key: string, fallback = ''): string {
  const v = data[key];
  return typeof v === 'string' ? v.trim() : fallback;
}

function numField(data: Record<string, unknown>, key: string, fallback = 0): number {
  const v = data[key];
  return typeof v === 'number' ? v : fallback;
}

function sendError(res: ServerResponse, err: unknown): void {
  sendJson(res, HTTP_BAD_REQUEST, { error: err instanceof Error ? err.message : String(err) });
}

function requireActiveBooks(session: UiWorkspaceSession, res: ServerResponse): string | null {
  if (session.activeBooksPath !== null) return session.activeBooksPath;
  sendJson(res, HTTP_BAD_REQUEST, { error: 'No active books loaded' });
  return null;
}

function serializeBigInts(value: unknown): unknown {
  if (typeof value === 'bigint') return value.toString();
  if (Array.isArray(value)) return value.map(serializeBigInts);
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, serializeBigInts(v)]),
    );
  }
  return value;
}

function runReTieOut(p: Record<string, unknown>): unknown {
  return computeRetainedEarningsTieOut({
    priorReturnYear: numField(p, 'priorReturnYear', DEFAULT_PRIOR_YEAR),
    currentYear: numField(p, 'currentYear', DEFAULT_CURRENT_YEAR),
    priorEndingReCents: parseCentsInput(p['priorEndingReCents'], 'priorEndingReCents'),
    netIncomeCents: parseCentsInput(p['netIncomeCents'], 'netIncomeCents'),
    distributionsCents: parseCentsInput(p['distributionsCents'], 'distributionsCents'),
    priorPeriodAdjCents: parseCentsInput(p['priorPeriodAdjCents'] ?? 0, 'priorPeriodAdjCents'),
    currentEndingReCents: parseCentsInput(p['currentEndingReCents'], 'currentEndingReCents'),
  });
}

function runMerchantGrossUp(p: Record<string, unknown>): unknown {
  const rawRows = Array.isArray(p['rows']) ? p['rows'] : [];
  const rows: MerchantPayoutRow[] = rawRows.map((item) => {
    const r = (typeof item === 'object' && item !== null ? item : {}) as Record<string, unknown>;
    return {
      id: strField(r, 'id'),
      payoutDate: strField(r, 'payoutDate'),
      grossCents: parseCentsInput(r['grossCents'], 'grossCents'),
      feeCents: parseCentsInput(r['feeCents'], 'feeCents'),
      refundCents: parseCentsInput(r['refundCents'] ?? 0, 'refundCents'),
      chargebackCents: parseCentsInput(r['chargebackCents'] ?? 0, 'chargebackCents'),
      netDepositCents: parseCentsInput(r['netDepositCents'], 'netDepositCents'),
    };
  });
  return computeMerchantGrossUp({ provider: (strField(p, 'provider', 'stripe') as MerchantProvider), rows });
}

function runScorpBasis(p: Record<string, unknown>): unknown {
  const debt = parseCentsInput(p['beginningDebtBasisCents'] ?? 0, 'beginningDebtBasisCents');
  return computeScorpBasis({
    shareholderName: strField(p, 'shareholderName', 'Shareholder'),
    taxYear: numField(p, 'taxYear', DEFAULT_CURRENT_YEAR),
    beginningStockBasisCents: parseCentsInput(p['beginningStockBasisCents'] ?? 0, 'beginningStockBasisCents'),
    beginningDebtBasisCents: debt,
    beginningDebtFaceCents: p['beginningDebtFaceCents'] !== undefined
      ? parseCentsInput(p['beginningDebtFaceCents'], 'beginningDebtFaceCents')
      : debt,
    incomeIncreasesCents: parseCentsInput(p['incomeIncreasesCents'] ?? 0, 'incomeIncreasesCents'),
    distributionsCents: parseCentsInput(p['distributionsCents'] ?? 0, 'distributionsCents'),
    nonDeductibleExpensesCents: parseCentsInput(p['nonDeductibleExpensesCents'] ?? 0, 'nonDeductibleExpensesCents'),
    lossesAndDeductionsCents: parseCentsInput(p['lossesAndDeductionsCents'] ?? 0, 'lossesAndDeductionsCents'),
  });
}

function runLoanAmort(p: Record<string, unknown>): unknown {
  return computeLoanAmortization({
    loanName: strField(p, 'loanName', 'Equipment Note'),
    principalCents: parseCentsInput(p['principalCents'], 'principalCents'),
    annualRateBps: numField(p, 'annualRateBps', 0),
    termMonths: numField(p, 'termMonths', DEFAULT_TERM_MONTHS),
    startDate: strField(p, 'startDate', '2026-01-01'),
    escrowCents: parseCentsInput(p['escrowCents'] ?? 0, 'escrowCents'),
  });
}

function runFixedAssetDisposal(p: Record<string, unknown>): unknown {
  return computeAssetDisposal({
    assetId: strField(p, 'assetId', 'FA-1'),
    assetName: strField(p, 'assetName', 'Asset'),
    disposalDate: strField(p, 'disposalDate', '2026-12-31'),
    costCents: parseCentsInput(p['costCents'], 'costCents'),
    accumDeprCents: parseCentsInput(p['accumDeprCents'], 'accumDeprCents'),
    proceedsCents: parseCentsInput(p['proceedsCents'], 'proceedsCents'),
    isSection1245Property: p['isSection1245Property'] !== false,
  });
}

function runLease(p: Record<string, unknown>): unknown {
  return computeAsc842LeaseSchedule({
    leaseName: strField(p, 'leaseName', 'Office Lease'),
    classification: (strField(p, 'classification', 'operating') as LeaseClassification),
    monthlyPaymentCents: parseCentsInput(p['monthlyPaymentCents'], 'monthlyPaymentCents'),
    termMonths: numField(p, 'termMonths', DEFAULT_TERM_MONTHS),
    discountRateBps: numField(p, 'discountRateBps', DEFAULT_DISCOUNT_RATE_BPS),
    startDate: strField(p, 'startDate', '2026-01-01'),
    initialDirectCostsCents: parseCentsInput(p['initialDirectCostsCents'] ?? 0, 'initialDirectCostsCents'),
  });
}

function runCogs(p: Record<string, unknown>): unknown {
  return computeInventoryCogs({
    method: 'periodic',
    beginningInventoryCents: parseCentsInput(p['beginningInventoryCents'] ?? 0, 'beginningInventoryCents'),
    purchasesCents: parseCentsInput(p['purchasesCents'] ?? 0, 'purchasesCents'),
    endingInventoryCents: parseCentsInput(p['endingInventoryCents'] ?? 0, 'endingInventoryCents'),
  });
}

function runNexus(p: Record<string, unknown>): unknown {
  const rows = Array.isArray(p['sales']) ? p['sales'] : [];
  return evaluateSalesTaxNexus(rows.map((item) => {
    const r = (typeof item === 'object' && item !== null ? item : {}) as Record<string, unknown>;
    return {
      state: strField(r, 'state'),
      revenueCents: parseCentsInput(r['revenueCents'] ?? 0, 'revenueCents'),
      transactionCount: numField(r, 'transactionCount', 0),
    };
  }));
}

function runForm8275(p: Record<string, unknown>): unknown {
  const rows = Array.isArray(p['positions']) ? p['positions'] : [];
  return evaluateForm8275Triggers(rows.map((item) => {
    const r = (typeof item === 'object' && item !== null ? item : {}) as Record<string, unknown>;
    return {
      id: strField(r, 'id'),
      description: strField(r, 'description'),
      taxImpactCents: parseCentsInput(r['taxImpactCents'] ?? 0, 'taxImpactCents'),
      authorityLevel: strField(r, 'authorityLevel', 'reasonable-basis') as TaxAuthorityLevel,
      contraryToRegulation: r['contraryToRegulation'] === true,
      novelPosition: r['novelPosition'] === true,
    };
  }));
}

const SCHEDULE_RUNNERS: ReadonlyMap<string, (p: Record<string, unknown>) => unknown> = new Map([
  ['re-tieout', runReTieOut],
  ['merchant-grossup', runMerchantGrossUp],
  ['scorp-basis', runScorpBasis],
  ['loan-amort', runLoanAmort],
  ['fixed-asset-disposal', runFixedAssetDisposal],
  ['lease', runLease],
  ['cogs', runCogs],
  ['nexus', runNexus],
  ['form-8275', runForm8275],
]);

async function handleRunSchedule(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const kind = strField(parsed.data, 'kind');
  const runner = SCHEDULE_RUNNERS.get(kind);
  if (runner === undefined) {
    sendJson(res, HTTP_BAD_REQUEST, { error: `Unknown schedule kind: ${kind}` });
    return;
  }
  const params = (typeof parsed.data['params'] === 'object' && parsed.data['params'] !== null
    ? parsed.data['params']
    : parsed.data) as Record<string, unknown>;
  try {
    sendJson(res, HTTP_OK, { kind, result: serializeBigInts(runner(params)) });
  } catch (err) {
    sendError(res, err);
  }
}

function handleGetCostingSummary(session: UiWorkspaceSession, res: ServerResponse): void {
  const booksPath = requireActiveBooks(session, res);
  if (booksPath === null) return;
  const store = CostingStore.open(booksPath);
  try {
    sendJson(res, HTTP_OK, { summary: serializeBigInts(store.getPortfolioRealization()) });
  } finally {
    store.close();
  }
}

async function handlePostJob(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const booksPath = requireActiveBooks(session, res);
  if (booksPath === null) return;
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const store = CostingStore.open(booksPath);
  try {
    const job = store.upsertJob({
      jobId: strField(parsed.data, 'jobId'),
      name: strField(parsed.data, 'name'),
      kind: (strField(parsed.data, 'kind', 'job') as CostJobKind),
      clientRef: strField(parsed.data, 'clientRef'),
      budgetHoursHundredths: numField(parsed.data, 'budgetHoursHundredths', 0),
      budgetCostCents: parseCentsInput(parsed.data['budgetCostCents'] ?? 0, 'budgetCostCents'),
      laborBurdenBps: numField(parsed.data, 'laborBurdenBps', 0),
      status: (strField(parsed.data, 'status', 'active') as CostJobStatus),
    });
    sendJson(res, HTTP_CREATED, { job: serializeBigInts(job) });
  } catch (err) {
    sendError(res, err);
  } finally {
    store.close();
  }
}

async function handleImportTimeBilling(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const booksPath = requireActiveBooks(session, res);
  if (booksPath === null) return;
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const store = CostingStore.open(booksPath);
  try {
    const handoff = parsed.data['handoff'] ?? parsed.data;
    const result = importTimeBillingHandoff(store, handoff);
    sendJson(res, HTTP_CREATED, { importResult: serializeBigInts(result) });
  } catch (err) {
    sendError(res, err);
  } finally {
    store.close();
  }
}

/** Handles CPA Schedules & Job Costing API routes. Returns true if handled. */
export async function handleSchedulesCostingApiRoute(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  ctx: { readonly pathname: string; readonly searchParams?: URLSearchParams; readonly debugLogger?: UiDebugLogger | null },
): Promise<boolean> {
  const key = `${(req.method ?? 'GET').toUpperCase()} ${ctx.pathname}`;
  if (key === 'GET /api/schedules/summary') {
    sendJson(res, HTTP_OK, { schedules: [...SCHEDULE_RUNNERS.keys()] });
    return true;
  }
  if (key === 'POST /api/schedules/run') { await handleRunSchedule(req, res); return true; }
  if (key === 'GET /api/costing/summary') { handleGetCostingSummary(session, res); return true; }
  if (key === 'POST /api/costing/job') { await handlePostJob(session, req, res); return true; }
  if (key === 'POST /api/costing/import-time-billing') { await handleImportTimeBilling(session, req, res); return true; }
  return handlePayrollMigrationsApiRoute(session, req, res, ctx);
}
