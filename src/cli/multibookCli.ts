/**
 * CLI subcommands for Multi-Book Policy Lenses, FP&A Covenant Simulation,
 * Assurance Engagement Profiles, and AU-C 450 SUM (ADR 0011).
 */
import { closeSync, constants as fsConstants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import {
  AssuranceStore,
  createAssuranceProfile,
  evaluateSum,
  recordMaterialityDecisionToKg,
  recordSumConclusionToKg,
} from '../assurance/index.ts';
import { formatMoney } from '../core/money.ts';
import { ClientKnowledgeGraph } from '../kg/workspace.ts';
import {
  MultiBookStore,
  computeLensComparison,
  parseStrictCents,
  resolvePolicyLenses,
  simulateFpaScenarios,
  type CovenantThresholds,
  type FpaScenarioInput,
  type LensComparison,
} from '../multibook/index.ts';
import { arg, opt, print, table, UsageError, type Ctx } from './context.ts';

const MAX_SCENARIO_FILE_BYTES = 2 * 1024 * 1024;

function parseLensList(raw: string | undefined): string[] {
  if (raw === undefined || raw.trim() === '') return ['book', 'tax', 'bank_covenant'];
  return raw.split(',').map((s) => s.trim()).filter(Boolean);
}

function buildComparisonPayload(cmp: LensComparison): Record<string, unknown> {
  return {
    period: cmp.period,
    baseLensId: cmp.baseLensId,
    projections: cmp.projections.map((p) => ({
      lensId: p.lens.id,
      name: p.lens.name,
      version: p.lens.version,
      policyHash: p.policyHash,
      netIncomeCents: p.incomeStatement.netIncomeCents.toString(),
      totalAssetsCents: p.balanceSheet.totalAssetsCents.toString(),
      balanced: p.trialBalance.balanced,
      adjustmentsApplied: p.adjustmentsApplied.length,
    })),
    bookToTaxBridge: cmp.bookToTaxBridge === null ? null : {
      bookNetIncomeCents: cmp.bookToTaxBridge.bookNetIncomeCents.toString(),
      totalPermanentCents: cmp.bookToTaxBridge.totalPermanentCents.toString(),
      totalTemporaryCents: cmp.bookToTaxBridge.totalTemporaryCents.toString(),
      taxableIncomeCents: cmp.bookToTaxBridge.taxableIncomeCents.toString(),
    },
  };
}

/** `sa lens-compare [--as-of DATE] [--lenses book,tax,bank_covenant] [--json]` */
export function lensCompareCommand(c: Ctx): number {
  const asOf = opt(c, 'as-of') ?? null;
  const store = MultiBookStore.open(c.books.path);
  try {
    const lenses = resolvePolicyLenses(parseLensList(opt(c, 'lenses')), store.listCustomLenses());
    const cmp = computeLensComparison(c.books, lenses, asOf, store.listAdjustments());
    return print(c, buildComparisonPayload(cmp), () =>
      table(
        ['LENS', 'NET INCOME', 'ASSETS', 'ADJS', 'BALANCED'],
        cmp.projections.map((p) => [
          p.lens.id, formatMoney(p.incomeStatement.netIncomeCents),
          formatMoney(p.balanceSheet.totalAssetsCents), String(p.adjustmentsApplied.length),
          p.trialBalance.balanced ? 'yes' : 'NO',
        ]),
      ),
    );
  } finally {
    store.close();
  }
}

interface RawScenarioJson {
  readonly id: string;
  readonly name: string;
  readonly electionKind: FpaScenarioInput['electionKind'];
  readonly annualDebtServiceCents: string | number;
  readonly totalDebtCents: string | number;
  readonly ebitdaAddbacksCents?: string | number;
  readonly covenants: {
    readonly minDscrBps?: number;
    readonly maxLeverageBps?: number;
    readonly minCurrentRatioBps?: number;
    readonly minNetWorthCents?: string | number;
  };
  readonly adjustments?: readonly {
    readonly lensId?: string;
    readonly kind: FpaScenarioInput['adjustments'][number]['kind'];
    readonly debitAccount: string;
    readonly creditAccount: string;
    readonly amountCents: string | number;
    readonly rationale: string;
    readonly effectiveDate: string;
    readonly authorityRef: string;
    readonly reversible: boolean;
  }[];
}

function hydrateCovenants(raw: RawScenarioJson['covenants']): CovenantThresholds {
  return {
    ...(raw.minDscrBps !== undefined ? { minDscrBps: raw.minDscrBps } : {}),
    ...(raw.maxLeverageBps !== undefined ? { maxLeverageBps: raw.maxLeverageBps } : {}),
    ...(raw.minCurrentRatioBps !== undefined ? { minCurrentRatioBps: raw.minCurrentRatioBps } : {}),
    ...(raw.minNetWorthCents !== undefined
      ? { minNetWorthCents: parseStrictCents(raw.minNetWorthCents, 'minNetWorthCents') }
      : {}),
  };
}

function hydrateScenario(raw: RawScenarioJson): FpaScenarioInput {
  return {
    id: raw.id,
    name: raw.name,
    electionKind: raw.electionKind,
    annualDebtServiceCents: parseStrictCents(raw.annualDebtServiceCents, 'annualDebtServiceCents'),
    totalDebtCents: parseStrictCents(raw.totalDebtCents, 'totalDebtCents'),
    ...(raw.ebitdaAddbacksCents !== undefined
      ? { ebitdaAddbacksCents: parseStrictCents(raw.ebitdaAddbacksCents, 'ebitdaAddbacksCents') }
      : {}),
    covenants: hydrateCovenants(raw.covenants),
    adjustments: (raw.adjustments ?? []).map((a) => ({
      lensId: a.lensId ?? 'custom',
      kind: a.kind,
      debitAccount: a.debitAccount,
      creditAccount: a.creditAccount,
      amountCents: parseStrictCents(a.amountCents, 'amountCents'),
      rationale: a.rationale,
      effectiveDate: a.effectiveDate,
      authorityRef: a.authorityRef,
      reversible: a.reversible,
    })),
  };
}

function readBoundedScenarioFile(filePath: string): string {
  if (lstatSync(filePath).isSymbolicLink()) throw new UsageError('scenarios file must not be a symlink');
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0);
  const fd = openSync(filePath, flags);
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new UsageError('scenarios path must be a regular file');
    if (st.size > MAX_SCENARIO_FILE_BYTES) {
      throw new UsageError(`scenarios file exceeds ${MAX_SCENARIO_FILE_BYTES} bytes`);
    }
    const buf = Buffer.alloc(st.size);
    const bytesRead = readSync(fd, buf, 0, st.size, 0);
    return buf.subarray(0, bytesRead).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

/** `sa covenant-sim <scenarios.json> [--as-of DATE] [--json]` */
export function covenantSimCommand(c: Ctx): number {
  const filePath = arg(c, 0, 'scenarios.json');
  const asOf = opt(c, 'as-of') ?? null;
  const parsed = JSON.parse(readBoundedScenarioFile(filePath)) as RawScenarioJson | RawScenarioJson[];
  const results = simulateFpaScenarios(c.books, (Array.isArray(parsed) ? parsed : [parsed]).map(hydrateScenario), asOf);
  const payload = results.map((r) => ({
    scenarioId: r.scenarioId, name: r.name, electionKind: r.electionKind,
    netIncomeCents: r.netIncomeCents.toString(), ebitdaCents: r.ebitdaCents.toString(),
    dscrBps: r.dscrBps, leverageBps: r.leverageBps, currentRatioBps: r.currentRatioBps, anyBreach: r.anyBreach,
  }));
  return print(c, payload, () =>
    table(
      ['SCENARIO', 'ELECTION', 'EBITDA', 'DSCR (BPS)', 'BREACH'],
      results.map((r) => [
        r.scenarioId, r.electionKind, formatMoney(r.ebitdaCents),
        r.dscrBps === null ? 'n/a' : String(r.dscrBps), r.anyBreach ? 'BREACH' : 'PASS',
      ]),
    ),
  );
}

/** `sa assurance-init --profile compilation|review|audit [--tax-year YYYY] [--overall CENTS] [--performance CENTS] [--trivial CENTS] [--json]` */
export function assuranceInitCommand(c: Ctx): number {
  const profileRaw = opt(c, 'profile');
  if (profileRaw === undefined) throw new UsageError('--profile compilation|review|audit is required');
  const year = Number(opt(c, 'tax-year') ?? String(new Date().getUTCFullYear()));
  const overall = parseStrictCents(opt(c, 'overall') ?? '1000000', 'overall');
  const performance = parseStrictCents(opt(c, 'performance') ?? String((overall * 75n) / 100n), 'performance');
  const trivial = parseStrictCents(opt(c, 'trivial') ?? String((overall * 5n) / 100n), 'trivial');
  const store = AssuranceStore.open(c.books.path);
  const kg = ClientKnowledgeGraph.open(c.books.path);
  try {
    const profile = createAssuranceProfile({
      clientId: kg.clientId, engagementYear: year,
      kind: profileRaw as 'compilation' | 'review' | 'audit',
      materiality: { overallMaterialityCents: overall, performanceMaterialityCents: performance, trivialThresholdCents: trivial },
    });
    store.saveProfile(profile);
    recordMaterialityDecisionToKg(kg, profile, opt(c, 'as') ?? 'cpa');
    const out = {
      clientId: profile.clientId, engagementYear: profile.engagementYear, kind: profile.kind,
      standardCode: profile.standardCode, procedureCount: profile.procedures.length,
      overallMaterialityCents: overall.toString(), performanceMaterialityCents: performance.toString(), trivialThresholdCents: trivial.toString(),
    };
    return print(c, out, () => `Initialized ${profile.standardCode} (${profile.kind}) engagement for FY${profile.engagementYear}.`);
  } finally {
    kg.close();
    store.close();
  }
}

/** `sa sum-report [--tax-year YYYY] [--json]` */
export function sumReportCommand(c: Ctx): number {
  const yearOpt = opt(c, 'tax-year');
  const year = yearOpt !== undefined ? Number(yearOpt) : undefined;
  const store = AssuranceStore.open(c.books.path);
  const kg = ClientKnowledgeGraph.open(c.books.path);
  try {
    const profile = store.getProfile(year);
    if (profile === null) throw new UsageError('No assurance profile found; run sa assurance-init first');
    const sum = evaluateSum(c.books, profile, store.listProposedJes(profile.engagementYear));
    recordSumConclusionToKg(kg, sum, opt(c, 'as') ?? 'cpa');
    const out = {
      engagementYear: sum.engagementYear, conclusion: sum.conclusion, summary: sum.summary,
      itemCount: sum.items.length, omittedTrivialCount: sum.omittedTrivialCount,
      rolloverTotalIncomeCents: sum.rolloverTotalIncomeCents.toString(),
      ironCurtainTotalIncomeCents: sum.ironCurtainTotalIncomeCents.toString(),
      overallMaterialityCents: sum.overallMaterialityCents.toString(),
    };
    return print(c, out, () => `${sum.summary} (Items: ${sum.items.length})`);
  } finally {
    kg.close();
    store.close();
  }
}
