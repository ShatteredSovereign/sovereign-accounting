/**
 * Loopback `sa ui` JSON API routes for Assurance Engagement Profiles,
 * Proposed vs. Unadopted JEs, and AU-C 450 SUM.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  AssuranceStore,
  acceptAndPostProposedJe,
  createAssuranceProfile,
  createProposedJeRecord,
  evaluateSum,
  passProposedJe,
  recordMaterialityDecisionToKg,
  recordSumConclusionToKg,
  type AssuranceEngagementProfile,
  type AssuranceProfileKind,
  type MisstatementKind,
  type ProposedJeLine,
  type ProposedJeRecord,
  type SumEvaluation,
  type SumItem,
} from '../assurance/index.ts';
import { Books } from '../core/books.ts';
import { ClientKnowledgeGraph } from '../kg/workspace.ts';
import { parseStrictCents } from '../multibook/validate.ts';
import { handleSchedulesCostingApiRoute } from './api-schedules-costing.ts';
import { readJsonBody, sendJson } from './security.ts';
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

function requireActiveBooks(session: UiWorkspaceSession, res: ServerResponse): string | null {
  if (session.activeBooksPath !== null) return session.activeBooksPath;
  sendJson(res, HTTP_BAD_REQUEST, { error: 'No active books loaded' });
  return null;
}

function serializeJe(je: ProposedJeRecord): Record<string, unknown> {
  return {
    ...je,
    priorPeriodCarryoverCents: je.priorPeriodCarryoverCents.toString(),
    lines: je.lines.map((l) => ({ account: l.account, amountCents: l.amountCents.toString(), memo: l.memo })),
  };
}

function serializeProfile(p: AssuranceEngagementProfile): Record<string, unknown> {
  return {
    ...p,
    materiality: {
      overallMaterialityCents: p.materiality.overallMaterialityCents.toString(),
      performanceMaterialityCents: p.materiality.performanceMaterialityCents.toString(),
      trivialThresholdCents: p.materiality.trivialThresholdCents.toString(),
    },
  };
}

function serializeSumItem(it: SumItem): Record<string, unknown> {
  return {
    ...it,
    incomeEffectCents: it.incomeEffectCents.toString(),
    priorPeriodEffectCents: it.priorPeriodEffectCents.toString(),
    rolloverIncomeEffectCents: it.rolloverIncomeEffectCents.toString(),
    ironCurtainIncomeEffectCents: it.ironCurtainIncomeEffectCents.toString(),
    assetsEffectCents: it.assetsEffectCents.toString(),
    liabilitiesEffectCents: it.liabilitiesEffectCents.toString(),
    equityEffectCents: it.equityEffectCents.toString(),
  };
}

function serializeSum(sum: SumEvaluation): Record<string, unknown> {
  return {
    ...sum,
    overallMaterialityCents: sum.overallMaterialityCents.toString(),
    performanceMaterialityCents: sum.performanceMaterialityCents.toString(),
    trivialThresholdCents: sum.trivialThresholdCents.toString(),
    rolloverTotalIncomeCents: sum.rolloverTotalIncomeCents.toString(),
    ironCurtainTotalIncomeCents: sum.ironCurtainTotalIncomeCents.toString(),
    totalAssetsEffectCents: sum.totalAssetsEffectCents.toString(),
    totalLiabilitiesEffectCents: sum.totalLiabilitiesEffectCents.toString(),
    totalEquityEffectCents: sum.totalEquityEffectCents.toString(),
    items: sum.items.map(serializeSumItem),
  };
}

function parseOptionalYear(searchParams: URLSearchParams): number | undefined {
  const raw = (searchParams.get('year') ?? '').trim();
  return raw !== '' ? Number(raw) : undefined;
}

function buildSummaryResponse(books: Books, store: AssuranceStore, year: number | undefined): Record<string, unknown> {
  const profile = store.getProfile(year);
  const targetYear = profile !== null ? profile.engagementYear : year;
  const jes = store.listProposedJes(targetYear);
  const sum = profile !== null ? evaluateSum(books, profile, jes) : null;
  return {
    profile: profile !== null ? serializeProfile(profile) : null,
    proposedJes: jes.map(serializeJe),
    sum: sum !== null ? serializeSum(sum) : null,
  };
}

function handleGetSummary(session: UiWorkspaceSession, searchParams: URLSearchParams, res: ServerResponse): void {
  const booksPath = requireActiveBooks(session, res);
  if (booksPath === null) return;
  const books = Books.open(booksPath);
  const store = AssuranceStore.open(booksPath);
  try {
    sendJson(res, HTTP_OK, buildSummaryResponse(books, store, parseOptionalYear(searchParams)));
  } catch (err) {
    sendError(res, err);
  } finally {
    store.close();
    books.close();
  }
}

async function handlePostProfile(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const booksPath = requireActiveBooks(session, res);
  if (booksPath === null) return;
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const d = parsed.data;
  const store = AssuranceStore.open(booksPath);
  const kg = ClientKnowledgeGraph.open(booksPath);
  try {
    const profile = createAssuranceProfile({
      clientId: kg.clientId,
      engagementYear: Number(d['engagementYear'] ?? new Date().getUTCFullYear()),
      kind: strField(d, 'kind', 'review') as AssuranceProfileKind,
      materiality: {
        overallMaterialityCents: parseStrictCents(d['overallMaterialityCents'], 'overallMaterialityCents'),
        performanceMaterialityCents: parseStrictCents(d['performanceMaterialityCents'], 'performanceMaterialityCents'),
        trivialThresholdCents: parseStrictCents(d['trivialThresholdCents'] ?? '0', 'trivialThresholdCents'),
      },
    });
    store.saveProfile(profile);
    recordMaterialityDecisionToKg(kg, profile, strField(d, 'actor', 'cpa'));
    sendJson(res, HTTP_CREATED, { profile: serializeProfile(profile) });
  } catch (err) {
    sendError(res, err);
  } finally {
    kg.close();
    store.close();
  }
}

function parseLinesField(raw: unknown): ProposedJeLine[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => {
    const obj = (typeof item === 'object' && item !== null ? item : {}) as Record<string, unknown>;
    return {
      account: typeof obj['account'] === 'string' ? obj['account'] : '',
      amountCents: parseStrictCents(obj['amountCents'], 'line.amountCents'),
      ...(typeof obj['memo'] === 'string' ? { memo: obj['memo'] } : {}),
    };
  });
}

async function handlePostProposedJe(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const booksPath = requireActiveBooks(session, res);
  if (booksPath === null) return;
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const d = parsed.data;
  const store = AssuranceStore.open(booksPath);
  try {
    const record = createProposedJeRecord({
      engagementYear: Number(d['engagementYear'] ?? new Date().getUTCFullYear()),
      date: strField(d, 'date', new Date().toISOString().slice(0, 10)),
      memo: strField(d, 'memo'),
      rationale: strField(d, 'rationale'),
      misstatementKind: strField(d, 'misstatementKind', 'factual') as MisstatementKind,
      priorPeriodCarryoverCents: parseStrictCents(d['priorPeriodCarryoverCents'] ?? '0', 'priorPeriodCarryoverCents'),
      lines: parseLinesField(d['lines']),
      proposedBy: strField(d, 'proposedBy', 'cpa'),
    });
    store.saveProposedJe(record);
    sendJson(res, HTTP_CREATED, { proposedJe: serializeJe(record) });
  } catch (err) {
    sendError(res, err);
  } finally {
    store.close();
  }
}

function applyJeDecision(
  books: Books,
  existing: ProposedJeRecord,
  decision: 'accept' | 'pass',
  opts: { readonly decidedBy: string; readonly note?: string },
): ProposedJeRecord {
  return decision === 'accept'
    ? acceptAndPostProposedJe(books, existing, opts)
    : passProposedJe(existing, opts);
}

function persistJeDecision(
  booksPath: string,
  input: { readonly id: string; readonly decision: 'accept' | 'pass'; readonly decidedBy: string; readonly note: string },
): { readonly status: number; readonly body: Record<string, unknown> } {
  const books = Books.open(booksPath);
  const store = AssuranceStore.open(booksPath);
  const kg = ClientKnowledgeGraph.open(booksPath);
  try {
    const existing = store.getProposedJe(input.id);
    if (existing === null) return { status: HTTP_NOT_FOUND, body: { error: 'Proposed JE not found' } };
    const opts = input.note !== '' ? { decidedBy: input.decidedBy, note: input.note } : { decidedBy: input.decidedBy };
    const updated = applyJeDecision(books, existing, input.decision, opts);
    store.saveProposedJe(updated);
    const profile = store.getProfile(updated.engagementYear);
    if (profile !== null && input.decision === 'pass') {
      recordSumConclusionToKg(kg, evaluateSum(books, profile, store.listProposedJes(updated.engagementYear)), input.decidedBy);
    }
    return { status: HTTP_OK, body: { proposedJe: serializeJe(updated) } };
  } finally {
    kg.close();
    store.close();
    books.close();
  }
}

async function handleDecideProposedJe(session: UiWorkspaceSession, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const booksPath = requireActiveBooks(session, res);
  if (booksPath === null) return;
  const parsed = await readJsonBody(req);
  if (!parsed.ok) { sendJson(res, parsed.status, { error: parsed.error }); return; }
  const d = parsed.data;
  const decision = strField(d, 'decision');
  if (decision !== 'accept' && decision !== 'pass') {
    sendJson(res, HTTP_BAD_REQUEST, { error: 'decision must be accept or pass' });
    return;
  }
  try {
    const out = persistJeDecision(booksPath, {
      id: strField(d, 'id'),
      decision,
      decidedBy: strField(d, 'decidedBy', 'owner'),
      note: strField(d, 'note', ''),
    });
    sendJson(res, out.status, out.body);
  } catch (err) {
    sendError(res, err);
  }
}

/** Handles `/api/assurance/*` routes. Returns true when handled. */
export async function handleAssuranceApiRoute(
  session: UiWorkspaceSession,
  req: IncomingMessage,
  res: ServerResponse,
  ctx: { readonly pathname: string; readonly searchParams: URLSearchParams },
): Promise<boolean> {
  const key = `${(req.method ?? 'GET').toUpperCase()} ${ctx.pathname}`;
  if (key === 'GET /api/assurance/summary') { handleGetSummary(session, ctx.searchParams, res); return true; }
  if (key === 'POST /api/assurance/profile') { await handlePostProfile(session, req, res); return true; }
  if (key === 'POST /api/assurance/proposed-je') { await handlePostProposedJe(session, req, res); return true; }
  if (key === 'POST /api/assurance/proposed-je/decide') { await handleDecideProposedJe(session, req, res); return true; }
  return handleSchedulesCostingApiRoute(session, req, res, ctx);
}
