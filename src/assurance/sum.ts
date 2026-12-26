/**
 * AU-C 450 Summary of Uncorrected Misstatements (SUM) dual-method engine:
 * evaluates both Rollover (current-period income) and Iron-Curtain (cumulative balance-sheet)
 * impacts against overall, performance, and trivial materiality thresholds in exact bigint cents.
 */
import type { Books } from '../core/books.ts';
import type { AccountClass } from '../core/events.ts';
import type { ClientKnowledgeGraph } from '../kg/workspace.ts';
import { validateMateriality } from './profiles.ts';
import type {
  AssuranceEngagementProfile,
  MaterialityThresholds,
  ProposedJeRecord,
  SumEvaluation,
  SumItem,
} from './types.ts';

function absBig(v: bigint): bigint {
  return v < 0n ? -v : v;
}

function maxAbs(values: readonly bigint[]): bigint {
  let max = 0n;
  for (const v of values) {
    const a = absBig(v);
    if (a > max) max = a;
  }
  return max;
}

function buildAccountClassMap(books: Books): Map<string, AccountClass> {
  const map = new Map<string, AccountClass>();
  for (const acct of books.accounts()) map.set(acct.number, acct.class);
  return map;
}

interface LineEffects { income: bigint; assets: bigint; liabilities: bigint; equity: bigint; }

function accumulateLineEffects(lines: ProposedJeRecord['lines'], classMap: ReadonlyMap<string, AccountClass>): LineEffects {
  const acc: LineEffects = { income: 0n, assets: 0n, liabilities: 0n, equity: 0n };
  for (const line of lines) {
    const cls = classMap.get(line.account);
    if (cls === 'R' || cls === 'X') acc.income -= line.amountCents;
    else if (cls === 'A') acc.assets += line.amountCents;
    else if (cls === 'L') acc.liabilities -= line.amountCents;
    else if (cls === 'E') acc.equity -= line.amountCents;
  }
  return acc;
}

function summarizeJeEffects(
  je: ProposedJeRecord,
  classMap: ReadonlyMap<string, AccountClass>,
  trivialThresholdCents: bigint,
): SumItem {
  const eff = accumulateLineEffects(je.lines, classMap);
  const incomeEffectCents = eff.income;
  const assetsEffectCents = eff.assets;
  const liabilitiesEffectCents = eff.liabilities;
  const equityEffectCents = eff.equity;
  const rolloverIncomeEffectCents = incomeEffectCents;
  const ironCurtainIncomeEffectCents = incomeEffectCents + je.priorPeriodCarryoverCents;
  const peak = maxAbs([rolloverIncomeEffectCents, ironCurtainIncomeEffectCents, assetsEffectCents, liabilitiesEffectCents, equityEffectCents]);
  return {
    proposedJeId: je.id,
    memo: je.memo,
    misstatementKind: je.misstatementKind,
    incomeEffectCents,
    priorPeriodEffectCents: je.priorPeriodCarryoverCents,
    rolloverIncomeEffectCents,
    ironCurtainIncomeEffectCents,
    assetsEffectCents,
    liabilitiesEffectCents,
    equityEffectCents,
    includedAboveTrivial: peak >= trivialThresholdCents,
  };
}

interface SumTotals {
  readonly rolloverTotalIncomeCents: bigint;
  readonly ironCurtainTotalIncomeCents: bigint;
  readonly totalAssetsEffectCents: bigint;
  readonly totalLiabilitiesEffectCents: bigint;
  readonly totalEquityEffectCents: bigint;
}

function aggregateSumItems(items: readonly SumItem[]): SumTotals {
  let rolloverTotalIncomeCents = 0n;
  let ironCurtainTotalIncomeCents = 0n;
  let totalAssetsEffectCents = 0n;
  let totalLiabilitiesEffectCents = 0n;
  let totalEquityEffectCents = 0n;
  for (const item of items) {
    rolloverTotalIncomeCents += item.rolloverIncomeEffectCents;
    ironCurtainTotalIncomeCents += item.ironCurtainIncomeEffectCents;
    totalAssetsEffectCents += item.assetsEffectCents;
    totalLiabilitiesEffectCents += item.liabilitiesEffectCents;
    totalEquityEffectCents += item.equityEffectCents;
  }
  return { rolloverTotalIncomeCents, ironCurtainTotalIncomeCents, totalAssetsEffectCents, totalLiabilitiesEffectCents, totalEquityEffectCents };
}

function evaluateBreaches(totals: SumTotals, mat: MaterialityThresholds): {
  readonly rolloverBreachesOverall: boolean;
  readonly ironCurtainBreachesOverall: boolean;
  readonly breachesPerformance: boolean;
  readonly conclusion: 'pass' | 'material_breach';
  readonly summary: string;
} {
  const rolloverBreachesOverall = absBig(totals.rolloverTotalIncomeCents) >= mat.overallMaterialityCents;
  const ironCurtainBreachesOverall = absBig(totals.ironCurtainTotalIncomeCents) >= mat.overallMaterialityCents;
  const peak = maxAbs([
    totals.rolloverTotalIncomeCents,
    totals.ironCurtainTotalIncomeCents,
    totals.totalAssetsEffectCents,
    totals.totalLiabilitiesEffectCents,
    totals.totalEquityEffectCents,
  ]);
  const breachesPerformance = peak >= mat.performanceMaterialityCents;
  const conclusion = peak >= mat.overallMaterialityCents ? 'material_breach' : 'pass';
  const summary = conclusion === 'material_breach'
    ? `AU-C 450 MATERIAL BREACH: uncorrected misstatements exceed overall materiality (${mat.overallMaterialityCents.toString()} cents).`
    : `AU-C 450 PASS: uncorrected misstatements remain below overall materiality (${mat.overallMaterialityCents.toString()} cents).`;
  return { rolloverBreachesOverall, ironCurtainBreachesOverall, breachesPerformance, conclusion, summary };
}

/** Evaluates the AU-C 450 Summary of Uncorrected Misstatements across all passed_unadopted JEs. */
export function evaluateSum(
  books: Books,
  profile: AssuranceEngagementProfile,
  proposedJes: readonly ProposedJeRecord[],
): SumEvaluation {
  const mat = validateMateriality(profile.materiality);
  const classMap = buildAccountClassMap(books);
  const passed = proposedJes.filter((je) => je.engagementYear === profile.engagementYear && je.status === 'passed_unadopted');
  const allItems = passed.map((je) => summarizeJeEffects(je, classMap, mat.trivialThresholdCents));
  const included = allItems.filter((item) => item.includedAboveTrivial);
  const totals = aggregateSumItems(included);
  const verdict = evaluateBreaches(totals, mat);
  return {
    engagementYear: profile.engagementYear,
    overallMaterialityCents: mat.overallMaterialityCents,
    performanceMaterialityCents: mat.performanceMaterialityCents,
    trivialThresholdCents: mat.trivialThresholdCents,
    items: included,
    omittedTrivialCount: allItems.length - included.length,
    ...totals,
    ...verdict,
  };
}

/** Records an AU-C 450 SUM evaluation conclusion into the client Knowledge Graph. */
export function recordSumConclusionToKg(kg: ClientKnowledgeGraph, sum: SumEvaluation, actor = 'cpa'): void {
  const id = `finding:sum:${sum.engagementYear}:${sum.conclusion}:${sum.items.length}`;
  if (kg.authored.getNode(id) !== null) return;
  kg.recordNode({
    id,
    actor,
    nodeType: 'finding',
    title: `AU-C 450 SUM (${sum.engagementYear}): ${sum.conclusion.toUpperCase()}`,
    body: `${sum.summary} Rollover=${sum.rolloverTotalIncomeCents.toString()}c, Iron-Curtain=${sum.ironCurtainTotalIncomeCents.toString()}c, Items=${sum.items.length}.`,
    ref: `sum:${sum.engagementYear}`,
    metadata: { engagementYear: String(sum.engagementYear), conclusion: sum.conclusion, itemCount: String(sum.items.length) },
  });
}
