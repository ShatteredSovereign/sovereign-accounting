/**
 * Deterministic, zero-LLM categorization and exact-cent split-transaction rules engine.
 * Rules execute before any LLM/heuristic; splits use integer basis points (10000 bps = 100%)
 * or exact fixed cents with exact penny conservation (FM-018, FM-023, FM-029).
 * Ambiguous multi-rule matches are surfaced explicitly for human Review Queue triage.
 */
import type { EntryDraft } from '../core/books.ts';
import { fail } from '../core/errors.ts';
import { assertCents } from '../core/money.ts';

/** Basis points representing 100.00% (exact integer arithmetic, zero floats). */
export const FULL_SPLIT_BPS = 10_000;

/** Transaction flow direction filter for a categorization rule. */
export type FlowDirection = 'inflow' | 'outflow' | 'any';

/** One split allocation leg using exact integer basis points (1..10000). */
export interface SplitLegSpec {
  readonly account: string;
  readonly basisPoints: number;
  readonly memo?: string;
}

/** Deterministic rule matching statement descriptions and amount bounds. */
export interface CategorizationRule {
  readonly id: string;
  readonly priority: number;
  readonly matchContains: readonly string[];
  readonly matchRegex?: readonly string[];
  readonly direction: FlowDirection;
  readonly minAbsCents?: bigint;
  readonly maxAbsCents?: bigint;
  readonly splits: readonly SplitLegSpec[];
}

/** Input transaction row to evaluate against deterministic categorization rules. */
export interface CategorizeTxInput {
  readonly date: string;
  readonly description: string;
  readonly amountCents: bigint;
  readonly bankAccount: string;
  readonly fallbackOffsetAccount: string;
  readonly source: string;
  readonly line: number;
  readonly quote?: string;
}

/** One resolved split leg in exact bigint cents. */
export interface AllocatedLeg {
  readonly account: string;
  readonly amountCents: bigint;
  readonly memo: string | null;
}

/** Evaluation result with explicit status (matched, ambiguous, or fallback) and balanced EntryDraft. */
export interface CategorizationResult {
  readonly status: 'matched' | 'ambiguous' | 'fallback';
  readonly matchedRuleIds: readonly string[];
  readonly needsReview: boolean;
  readonly allocations: readonly AllocatedLeg[];
  readonly draft: EntryDraft;
}

function validateSplits(ruleId: string, splits: readonly SplitLegSpec[]): void {
  if (splits.length === 0) fail('INVALID_INPUT', `rule "${ruleId}" must define at least one split leg`);
  let totalBps = 0;
  for (const leg of splits) {
    if (!Number.isInteger(leg.basisPoints) || leg.basisPoints <= 0 || leg.basisPoints > FULL_SPLIT_BPS) {
      fail('INVALID_INPUT', `rule "${ruleId}" split basisPoints must be integer in 1..10000`);
    }
    totalBps += leg.basisPoints;
  }
  if (totalBps !== FULL_SPLIT_BPS) {
    fail('UNBALANCED', `rule "${ruleId}" split basisPoints sum to ${totalBps}, expected ${FULL_SPLIT_BPS}`);
  }
}

function assertRegexToken(ruleId: string, pattern: string): void {
  if (pattern.trim() === '') fail('INVALID_INPUT', `rule "${ruleId}" matchRegex tokens must be non-empty`);
  try {
    RegExp(pattern, 'i');
  } catch {
    fail('INVALID_INPUT', `rule "${ruleId}" matchRegex token is not a valid pattern`);
  }
}

function assertRuleMatchers(rule: CategorizationRule): void {
  const regex = rule.matchRegex ?? [];
  if (rule.matchContains.length === 0 && regex.length === 0) {
    fail('INVALID_INPUT', `rule "${rule.id}" must have non-empty matchContains tokens`);
  }
  if (rule.matchContains.some((s) => s.trim() === '')) {
    fail('INVALID_INPUT', `rule "${rule.id}" must have non-empty matchContains tokens`);
  }
  for (const pattern of regex) assertRegexToken(rule.id, pattern);
}

/** Validate a categorization rule before use (fail-closed on bad bps or bounds, FM-029). */
export function validateCategorizationRule(rule: CategorizationRule): CategorizationRule {
  if (rule.id.trim() === '') fail('INVALID_INPUT', 'rule id must be non-empty');
  if (!Number.isFinite(rule.priority) || !Number.isInteger(rule.priority)) {
    fail('INVALID_INPUT', `rule "${rule.id}" priority must be a finite integer`);
  }
  assertRuleMatchers(rule);
  if (rule.minAbsCents !== undefined) assertCents(rule.minAbsCents, 'minAbsCents');
  if (rule.maxAbsCents !== undefined) assertCents(rule.maxAbsCents, 'maxAbsCents');
  validateSplits(rule.id, rule.splits);
  return rule;
}

/**
 * Allocate an exact bigint cent amount across basis-point split legs with zero penny drift.
 * Any rounding remainder (0..n-1 cents) is deterministically placed on the final leg.
 */
export function allocateSplitCents(
  totalCents: bigint,
  splits: readonly SplitLegSpec[],
): readonly AllocatedLeg[] {
  assertCents(totalCents, 'totalCents');
  validateSplits('split', splits);
  const full = BigInt(FULL_SPLIT_BPS);
  const allocated: AllocatedLeg[] = [];
  let running = 0n;
  for (let i = 0; i < splits.length; i += 1) {
    const leg = splits[i];
    if (leg === undefined) continue;
    const isLast = i === splits.length - 1;
    const share = isLast ? totalCents - running : (totalCents * BigInt(leg.basisPoints)) / full;
    running += share;
    allocated.push({ account: leg.account, amountCents: share, memo: leg.memo ?? null });
  }
  return allocated;
}

function directionMatches(direction: FlowDirection, amountCents: bigint): boolean {
  if (direction === 'any') return true;
  return direction === 'inflow' ? amountCents > 0n : amountCents < 0n;
}

function containsTokensMatch(rule: CategorizationRule, description: string): boolean {
  if (rule.matchContains.length === 0) return true;
  const lower = description.toLowerCase();
  return rule.matchContains.every((tok) => lower.includes(tok.toLowerCase()));
}

function regexTokensMatch(rule: CategorizationRule, description: string): boolean {
  const patterns = rule.matchRegex ?? [];
  if (patterns.length === 0) return true;
  return patterns.some((pattern) => new RegExp(pattern, 'i').test(description));
}

function amountBoundsMatch(rule: CategorizationRule, amountCents: bigint): boolean {
  const abs = amountCents < 0n ? -amountCents : amountCents;
  if (rule.minAbsCents !== undefined && abs < rule.minAbsCents) return false;
  if (rule.maxAbsCents !== undefined && abs > rule.maxAbsCents) return false;
  return true;
}

function ruleMatchesTx(rule: CategorizationRule, tx: CategorizeTxInput): boolean {
  if (!directionMatches(rule.direction, tx.amountCents)) return false;
  if (!amountBoundsMatch(rule, tx.amountCents)) return false;
  return containsTokensMatch(rule, tx.description) && regexTokensMatch(rule, tx.description);
}

function buildDraft(
  tx: CategorizeTxInput,
  allocations: readonly AllocatedLeg[],
  memoSuffix: string,
): EntryDraft {
  const lines = [
    { account: tx.bankAccount, amountCents: tx.amountCents },
    ...allocations.map((a) => ({
      account: a.account,
      amountCents: a.amountCents,
      ...(a.memo !== null ? { memo: a.memo } : {}),
    })),
  ];
  return {
    date: tx.date,
    memo: `${tx.description}${memoSuffix}`,
    lines,
    cites: [{ source: tx.source, line: tx.line, ...(tx.quote !== undefined ? { quote: tx.quote } : {}) }],
  };
}

/**
 * Evaluate deterministic rules against a single transaction.
 * Highest-priority unique match wins; ties at top priority are marked 'ambiguous' and routed
 * to fallbackOffsetAccount with needsReview = true so no silent AI/rule guesswork occurs.
 */
export function categorizeTransaction(
  tx: CategorizeTxInput,
  rules: readonly CategorizationRule[],
): CategorizationResult {
  assertCents(tx.amountCents, 'tx.amountCents');
  if (tx.amountCents === 0n) fail('INVALID_INPUT', 'cannot categorize a zero-cent transaction');
  const validated = rules.map(validateCategorizationRule);
  const hits = validated.filter((r) => ruleMatchesTx(r, tx)).sort((a, b) => a.priority - b.priority);
  const top = hits[0];
  if (top === undefined) {
    const allocations: AllocatedLeg[] = [
      { account: tx.fallbackOffsetAccount, amountCents: -tx.amountCents, memo: 'uncategorised; review required' },
    ];
    return {
      status: 'fallback',
      matchedRuleIds: [],
      needsReview: true,
      allocations,
      draft: buildDraft(tx, allocations, ''),
    };
  }
  const topTies = hits.filter((r) => r.priority === top.priority);
  if (topTies.length > 1) {
    const ids = topTies.map((r) => r.id);
    const allocations: AllocatedLeg[] = [
      { account: tx.fallbackOffsetAccount, amountCents: -tx.amountCents, memo: `ambiguous rules: ${ids.join(', ')}` },
    ];
    return {
      status: 'ambiguous',
      matchedRuleIds: ids,
      needsReview: true,
      allocations,
      draft: buildDraft(tx, allocations, ' [ambiguous rule match]'),
    };
  }
  const allocations = allocateSplitCents(-tx.amountCents, top.splits);
  return {
    status: 'matched',
    matchedRuleIds: [top.id],
    needsReview: false,
    allocations,
    draft: buildDraft(tx, allocations, ` [rule:${top.id}]`),
  };
}
