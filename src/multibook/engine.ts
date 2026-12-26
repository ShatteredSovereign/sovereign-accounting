/**
 * Deterministic Multi-Book Policy Lenses engine (ADR 0011).
 * Projects Book, Tax, Bank-Covenant, and custom policy lenses non-destructively over the canonical GL.
 */
import type { Books } from '../core/books.ts';
import { canonicalize } from '../core/canonical.ts';
import { fail } from '../core/errors.ts';
import {
  buildBalanceSheet,
  buildBookToTaxBridge,
  buildIncomeStatement,
  type BookToTaxBridge,
  type BookToTaxItem,
} from '../core/financial-statements.ts';
import { sha256, toHex } from '../core/hash.ts';
import type { TrialBalance, TrialBalanceRow } from '../core/reports.ts';
import { isoDate } from '../core/validate.ts';
import type { ClientKnowledgeGraph } from '../kg/workspace.ts';
import type {
  LensAdjustment,
  LensComparison,
  LensDeltaRow,
  LensDeltaSummary,
  LensId,
  LensProjection,
  PolicyLens,
} from './types.ts';
import { assertLensId, assertNonEmptyText, validateLensAdjustment } from './validate.ts';

/** Built-in policy lenses defined by ADR 0011. */
export const BUILT_IN_LENSES: ReadonlyMap<string, PolicyLens> = new Map<string, PolicyLens>([
  ['book', {
    id: 'book', name: 'Book (Historical Cost GAAP)', kind: 'book', version: '1.0.0', isCustom: false,
    description: 'Canonical historical-cost accrual general ledger; never altered by lens overlays.',
    rules: ['historical_cost_only', 'accrual_recognition', 'immutable_base_gl'],
  }],
  ['tax', {
    id: 'tax', name: 'Tax Basis (Workpaper Projection)', kind: 'tax', version: '1.0.0', isCustom: false,
    description: 'Tax-basis workpaper overlay (M-1/M-3 permanent & temporary adjustments; ADR 0007).',
    rules: ['book_to_tax_m1_m3', 'depreciation_differences', 'cash_vs_accrual_elections'],
  }],
  ['bank_covenant', {
    id: 'bank_covenant', name: 'Bank-Covenant Basis', kind: 'bank_covenant', version: '1.0.0', isCustom: false,
    description: 'Lender covenant projection with permitted EBITDA addbacks and capitalization rules.',
    rules: ['lender_addbacks', 'dscr_leverage_tracking', 'non_destructive_overlay'],
  }],
]);

/** Creates a validated custom named PolicyLens (always marked isCustom: true per ADR 0011). */
export function createCustomLens(input: {
  readonly id: string;
  readonly name: string;
  readonly version?: string;
  readonly description?: string;
  readonly rules?: readonly string[];
}): PolicyLens {
  const id = assertLensId(input.id, 'id');
  if (BUILT_IN_LENSES.has(id)) {
    fail('INVALID_INPUT', `Lens id '${id}' is reserved for a built-in policy lens`);
  }
  return {
    id,
    name: assertNonEmptyText(input.name, 'name'),
    kind: 'custom',
    version: assertNonEmptyText(input.version ?? '1.0.0', 'version'),
    description: (input.description ?? 'Custom FP&A / internal analytics policy lens.').trim(),
    isCustom: true,
    rules: input.rules ?? ['custom_policy_overlay'],
  };
}

/** Resolves a list of lens IDs into PolicyLens objects using built-in + optional custom lenses. */
export function resolvePolicyLenses(
  lensIds: readonly LensId[],
  customLenses: readonly PolicyLens[] = [],
): PolicyLens[] {
  const customMap = new Map(customLenses.map((l) => [l.id, l]));
  const out: PolicyLens[] = [];
  const seen = new Set<string>();
  for (const rawId of lensIds) {
    const id = assertLensId(rawId, 'lensId');
    if (seen.has(id)) continue;
    const found = BUILT_IN_LENSES.get(id) ?? customMap.get(id);
    if (found === undefined) fail('NOT_FOUND', `Unknown policy lens: ${id}`);
    seen.add(id);
    out.push(found);
  }
  return out;
}

function buildAccountLookup(books: Books): Map<string, TrialBalanceRow> {
  const map = new Map<string, TrialBalanceRow>();
  for (const acct of books.accounts()) {
    map.set(acct.number, {
      account: acct.number,
      name: acct.name,
      class: acct.class,
      normal: acct.normal,
      balanceCents: 0n,
      debitCents: 0n,
      creditCents: 0n,
    });
  }
  return map;
}

function assertAccountExists(accountMeta: ReadonlyMap<string, TrialBalanceRow>, account: string, role: string): void {
  if (!accountMeta.has(account)) {
    fail('NOT_FOUND', `Lens adjustment ${role} '${account}' does not exist in COA`);
  }
}

function foldAdjustments(
  baseTb: TrialBalance,
  accountMeta: ReadonlyMap<string, TrialBalanceRow>,
  adjustments: readonly LensAdjustment[],
): Map<string, bigint> {
  const sums = new Map<string, bigint>();
  for (const row of baseTb.rows) sums.set(row.account, row.balanceCents);
  for (const adj of adjustments) {
    assertAccountExists(accountMeta, adj.debitAccount, 'debitAccount');
    assertAccountExists(accountMeta, adj.creditAccount, 'creditAccount');
    sums.set(adj.debitAccount, (sums.get(adj.debitAccount) ?? 0n) + adj.amountCents);
    sums.set(adj.creditAccount, (sums.get(adj.creditAccount) ?? 0n) - adj.amountCents);
  }
  return sums;
}

function toBalanceRow(meta: TrialBalanceRow, balance: bigint): TrialBalanceRow {
  const debitCents = balance > 0n ? balance : 0n;
  const creditCents = balance < 0n ? -balance : 0n;
  return { ...meta, balanceCents: balance, debitCents, creditCents };
}

function materializeTrialBalance(
  asOf: string | null,
  accountMeta: ReadonlyMap<string, TrialBalanceRow>,
  sums: ReadonlyMap<string, bigint>,
): TrialBalance {
  const rows: TrialBalanceRow[] = [];
  let totalDebitCents = 0n;
  let totalCreditCents = 0n;
  for (const acctNum of [...accountMeta.keys()].sort()) {
    const balance = sums.get(acctNum) ?? 0n;
    const meta = accountMeta.get(acctNum);
    if (balance === 0n || meta === undefined) continue;
    const row = toBalanceRow(meta, balance);
    totalDebitCents += row.debitCents;
    totalCreditCents += row.creditCents;
    rows.push(row);
  }
  return { asOf, rows, totalDebitCents, totalCreditCents, balanced: totalDebitCents === totalCreditCents };
}

function computePolicyHash(lens: PolicyLens, asOf: string | null, adjustments: readonly LensAdjustment[]): string {
  const payload = canonicalize({
    lensId: lens.id,
    version: lens.version,
    asOf,
    adjustments: adjustments.map((a) => ({
      id: a.id,
      kind: a.kind,
      debitAccount: a.debitAccount,
      creditAccount: a.creditAccount,
      amountCents: a.amountCents.toString(),
      effectiveDate: a.effectiveDate,
      authorityRef: a.authorityRef,
    })),
  });
  return toHex(sha256(payload));
}

function selectLensAdjustments(
  lensId: string,
  adjustments: readonly LensAdjustment[],
  asOf: string | null,
): LensAdjustment[] {
  if (lensId === 'book') return [];
  return adjustments
    .map((a, idx) => validateLensAdjustment(a, `adj-${idx + 1}`))
    .filter((a) => a.lensId === lensId && (asOf === null || a.effectiveDate <= asOf))
    .sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate) || a.id.localeCompare(b.id));
}

/** Projects a single policy lens deterministically over the canonical GL without mutating Books. */
export function projectLens(
  books: Books,
  lens: PolicyLens,
  adjustments: readonly LensAdjustment[],
  asOf: string | null = null,
): LensProjection {
  if (asOf !== null) isoDate(asOf, 'asOf');
  const baseTb = books.trialBalance(asOf !== null ? { asOf } : undefined);
  const accountMeta = buildAccountLookup(books);
  const matching = selectLensAdjustments(lens.id, adjustments, asOf);
  const sums = foldAdjustments(baseTb, accountMeta, matching);
  const tb = materializeTrialBalance(baseTb.asOf, accountMeta, sums);
  return {
    lens,
    asOf,
    trialBalance: tb,
    incomeStatement: buildIncomeStatement(tb),
    balanceSheet: buildBalanceSheet(tb),
    adjustmentsApplied: matching,
    policyHash: computePolicyHash(lens, asOf, matching),
  };
}

function mapAdjustmentCauses(adjustments: readonly LensAdjustment[]): Map<string, string[]> {
  const causes = new Map<string, string[]>();
  for (const adj of adjustments) {
    for (const acct of [adj.debitAccount, adj.creditAccount]) {
      const list = causes.get(acct) ?? [];
      list.push(adj.id);
      causes.set(acct, list);
    }
  }
  return causes;
}

function buildDeltaSummary(
  baseProj: LensProjection,
  targetProj: LensProjection,
  accountMeta: ReadonlyMap<string, TrialBalanceRow>,
): LensDeltaSummary {
  const baseMap = new Map(baseProj.trialBalance.rows.map((r) => [r.account, r.balanceCents]));
  const targetMap = new Map(targetProj.trialBalance.rows.map((r) => [r.account, r.balanceCents]));
  const causes = mapAdjustmentCauses(targetProj.adjustmentsApplied);
  const rows: LensDeltaRow[] = [];
  for (const acct of [...new Set([...baseMap.keys(), ...targetMap.keys()])].sort()) {
    const baseBalanceCents = baseMap.get(acct) ?? 0n;
    const targetBalanceCents = targetMap.get(acct) ?? 0n;
    const deltaCents = targetBalanceCents - baseBalanceCents;
    const meta = accountMeta.get(acct);
    if (deltaCents === 0n || meta === undefined) continue;
    rows.push({
      account: acct,
      name: meta.name,
      class: meta.class,
      baseBalanceCents,
      targetBalanceCents,
      deltaCents,
      causedByAdjustmentIds: causes.get(acct) ?? [],
    });
  }
  return { targetLensId: targetProj.lens.id, rows };
}

function computeIncomeEffect(adj: LensAdjustment, accountMeta: ReadonlyMap<string, TrialBalanceRow>): bigint {
  const debitClass = accountMeta.get(adj.debitAccount)?.class;
  const creditClass = accountMeta.get(adj.creditAccount)?.class;
  let effect = 0n;
  if (debitClass === 'X' || debitClass === 'R') effect -= adj.amountCents;
  if (creditClass === 'R' || creditClass === 'X') effect += adj.amountCents;
  return effect;
}

function buildTaxBridge(
  bookProj: LensProjection,
  taxProj: LensProjection,
  accountMeta: ReadonlyMap<string, TrialBalanceRow>,
): BookToTaxBridge {
  const items: BookToTaxItem[] = [];
  for (const adj of taxProj.adjustmentsApplied) {
    const incomeDelta = computeIncomeEffect(adj, accountMeta);
    if (incomeDelta === 0n) continue;
    items.push({ code: adj.authorityRef, description: adj.rationale, kind: adj.taxDiffKind, amountCents: incomeDelta });
  }
  return buildBookToTaxBridge(bookProj.incomeStatement.netIncomeCents, items);
}

/** Computes side-by-side multi-book projections, per-account deltas, and exact Book-to-Tax bridge. */
export function computeLensComparison(
  books: Books,
  lenses: readonly PolicyLens[],
  period: string | null = null,
  adjustments: readonly LensAdjustment[] = [],
): LensComparison {
  if (lenses.length === 0) fail('INVALID_INPUT', 'At least one policy lens is required');
  const accountMeta = buildAccountLookup(books);
  const projections = lenses.map((lens) => projectLens(books, lens, adjustments, period));
  const baseProj = projections.find((p) => p.lens.id === 'book') ?? projections[0];
  if (baseProj === undefined) fail('INVALID_INPUT', 'At least one policy lens is required');
  const deltas = projections
    .filter((p) => p.lens.id !== baseProj.lens.id)
    .map((target) => buildDeltaSummary(baseProj, target, accountMeta));
  const taxProj = projections.find((p) => p.lens.id === 'tax');
  const bookToTaxBridge = taxProj !== undefined ? buildTaxBridge(baseProj, taxProj, accountMeta) : null;
  return { period, baseLensId: baseProj.lens.id, projections, deltas, bookToTaxBridge };
}

/** Records a lens election / adjustment decision into the client Knowledge Graph. */
export function recordLensDecisionToKg(kg: ClientKnowledgeGraph, adjustment: LensAdjustment, actor = 'cpa'): void {
  const id = `decision:lens:${adjustment.id}`;
  if (kg.authored.getNode(id) !== null) return;
  kg.recordNode({
    id,
    actor,
    nodeType: 'decision',
    title: `Policy lens [${adjustment.lensId}] ${adjustment.kind}: ${adjustment.authorityRef}`,
    body: `DR ${adjustment.debitAccount} / CR ${adjustment.creditAccount} for ${adjustment.amountCents.toString()} cents on ${adjustment.effectiveDate}. Rationale: ${adjustment.rationale}`,
    ref: `lens:${adjustment.lensId}:${adjustment.id}`,
    metadata: { lensId: adjustment.lensId, kind: adjustment.kind, authorityRef: adjustment.authorityRef, effectiveDate: adjustment.effectiveDate },
  });
}
