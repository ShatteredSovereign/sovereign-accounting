/**
 * Date-bounded household (dependent merge/unmerge) & multi-tiered business ownership
 * write operations with cycle detection and ownership-sum validation (<= 100%).
 */
import { randomUUID } from 'node:crypto';
import { fail } from '../core/errors.ts';
import { loadClientGraph, saveClientGraph } from './store.ts';
import type { AddRelationshipInput, ClientGraphState, RelationshipKind, RelationshipLink } from './types.ts';

const MIN_TAX_YEAR = 1900;
const MAX_TAX_YEAR = 2200;
const MAX_OWNERSHIP_PCT = 100;
const PCT_PRECISION = 10_000;
const OWNERSHIP_EPSILON = 1e-6;
export const BUSINESS_KINDS: ReadonlySet<RelationshipKind> = new Set<RelationshipKind>([
  'parent_company',
  'subsidiary',
  'partner_owner',
]);
const ALL_KINDS: ReadonlySet<string> = new Set<string>([
  'parent_of',
  'dependent_of',
  'parent_company',
  'subsidiary',
  'partner_owner',
]);

/** Rounds an ownership percentage to 4 decimal places deterministically. */
export function roundOwnershipPct(value: number): number {
  return Math.round(value * PCT_PRECISION) / PCT_PRECISION;
}

/** Validates an integer tax year within supported accounting bounds. */
export function validateTaxYear(year: number, label: string): number {
  if (!Number.isFinite(year) || !Number.isInteger(year) || year < MIN_TAX_YEAR || year > MAX_TAX_YEAR) {
    fail('INVALID_INPUT', `${label} must be an integer year between ${MIN_TAX_YEAR} and ${MAX_TAX_YEAR}`);
  }
  return year;
}

/** Returns true when a relationship link is active in the specified tax year. */
export function isLinkActiveInYear(link: RelationshipLink, taxYear: number): boolean {
  return link.effectiveFromYear <= taxYear && (link.effectiveToYear === null || taxYear <= link.effectiveToYear);
}

function rangesOverlap(aFrom: number, aTo: number | null, bFrom: number, bTo: number | null): boolean {
  const endA = aTo ?? MAX_TAX_YEAR;
  const endB = bTo ?? MAX_TAX_YEAR;
  return aFrom <= endB && bFrom <= endA;
}

/** Normalizes business link direction into (ownerUuid -> ownedEntityUuid). */
export function normalizeOwnershipEdge(link: Pick<RelationshipLink, 'fromClientUuid' | 'toClientUuid' | 'kind'>): {
  ownerUuid: string;
  entityUuid: string;
} {
  if (link.kind === 'subsidiary') {
    return { ownerUuid: link.toClientUuid, entityUuid: link.fromClientUuid };
  }
  return { ownerUuid: link.fromClientUuid, entityUuid: link.toClientUuid };
}

function enqueueUnvisited(neighbors: readonly string[], visited: ReadonlySet<string>, queue: string[]): void {
  for (const next of neighbors) {
    if (!visited.has(next)) queue.push(next);
  }
}

function hasPath(adj: ReadonlyMap<string, readonly string[]>, start: string, target: string): boolean {
  const visited = new Set<string>();
  const queue: string[] = [start];
  while (queue.length > 0) {
    const curr = queue.shift();
    if (curr === undefined) break;
    if (curr === target) return true;
    if (visited.has(curr)) continue;
    visited.add(curr);
    enqueueUnvisited(adj.get(curr) ?? [], visited, queue);
  }
  return false;
}

function assertNoOwnershipCycle(
  existingLinks: readonly RelationshipLink[],
  candidate: { ownerUuid: string; entityUuid: string; fromYear: number; toYear: number | null },
): void {
  const adj = new Map<string, string[]>();
  for (const link of existingLinks) {
    if (!BUSINESS_KINDS.has(link.kind)) continue;
    if (!rangesOverlap(link.effectiveFromYear, link.effectiveToYear, candidate.fromYear, candidate.toYear)) continue;
    const edge = normalizeOwnershipEdge(link);
    const list = adj.get(edge.ownerUuid) ?? [];
    list.push(edge.entityUuid);
    adj.set(edge.ownerUuid, list);
  }
  if (hasPath(adj, candidate.entityUuid, candidate.ownerUuid)) {
    fail('NOT_ALLOWED', `business ownership cycle detected involving ${candidate.ownerUuid} -> ${candidate.entityUuid}`);
  }
}

function sumOwnershipInYear(links: readonly RelationshipLink[], year: number, basePct: number): number {
  let sum = basePct;
  for (const l of links) {
    if (isLinkActiveInYear(l, year)) sum += l.ownershipPct ?? 0;
  }
  return sum;
}

function assertOwnershipSumWithinLimit(
  existingLinks: readonly RelationshipLink[],
  candidate: { entityUuid: string; pct: number; fromYear: number; toYear: number | null },
): void {
  const overlapping = existingLinks.filter(
    (l) =>
      BUSINESS_KINDS.has(l.kind) &&
      normalizeOwnershipEdge(l).entityUuid === candidate.entityUuid &&
      rangesOverlap(l.effectiveFromYear, l.effectiveToYear, candidate.fromYear, candidate.toYear),
  );
  const checkYears = new Set<number>([candidate.fromYear]);
  for (const l of overlapping) checkYears.add(Math.max(candidate.fromYear, l.effectiveFromYear));

  for (const yr of checkYears) {
    const sum = sumOwnershipInYear(overlapping, yr, candidate.pct);
    if (sum > MAX_OWNERSHIP_PCT + OWNERSHIP_EPSILON) {
      fail('INVALID_INPUT', `total ownership of entity ${candidate.entityUuid} in tax year ${yr} exceeds 100% (${sum.toFixed(2)}%)`);
    }
  }
}

function validateOwnershipPct(kind: RelationshipKind, pct: number | null | undefined): number | null {
  if (!BUSINESS_KINDS.has(kind)) return null;
  if (typeof pct !== 'number' || !Number.isFinite(pct) || pct <= 0 || pct > MAX_OWNERSHIP_PCT) {
    fail('INVALID_INPUT', 'business ownership links require a finite ownershipPct between (0, 100]');
  }
  return roundOwnershipPct(pct);
}

function assertClientsExist(state: ClientGraphState, fromUuid: string, toUuid: string): void {
  if (!state.clients.some((c) => c.uuid === fromUuid)) fail('NOT_FOUND', `fromClientUuid not found: "${fromUuid}"`);
  if (!state.clients.some((c) => c.uuid === toUuid)) fail('NOT_FOUND', `toClientUuid not found: "${toUuid}"`);
}

function resolveYearRange(fromRaw: number, toRaw: number | null | undefined): { fromYear: number; toYear: number | null } {
  const fromYear = validateTaxYear(fromRaw, 'effectiveFromYear');
  const toYear = toRaw === undefined || toRaw === null ? null : validateTaxYear(toRaw, 'effectiveToYear');
  if (toYear !== null && toYear < fromYear) fail('INVALID_INPUT', 'effectiveToYear cannot precede effectiveFromYear');
  return { fromYear, toYear };
}

/** Adds a date-bounded household or multi-tiered business relationship link. */
export function addRelationshipLink(dataDir: string, input: AddRelationshipInput): RelationshipLink {
  if (!ALL_KINDS.has(input.kind)) fail('INVALID_INPUT', `invalid relationship kind: "${input.kind}"`);
  if (input.fromClientUuid === input.toClientUuid) fail('INVALID_INPUT', 'cannot link a client to itself');

  const { fromYear, toYear } = resolveYearRange(input.effectiveFromYear, input.effectiveToYear);
  const state = loadClientGraph(dataDir);
  assertClientsExist(state, input.fromClientUuid, input.toClientUuid);

  const pct = validateOwnershipPct(input.kind, input.ownershipPct);
  if (pct !== null) {
    const edge = normalizeOwnershipEdge(input);
    assertNoOwnershipCycle(state.links, { ...edge, fromYear, toYear });
    assertOwnershipSumWithinLimit(state.links, { entityUuid: edge.entityUuid, pct, fromYear, toYear });
  }

  const now = input.now ?? new Date().toISOString();
  const link: RelationshipLink = {
    id: randomUUID(),
    fromClientUuid: input.fromClientUuid,
    toClientUuid: input.toClientUuid,
    kind: input.kind,
    effectiveFromYear: fromYear,
    effectiveToYear: toYear,
    ownershipPct: pct,
    ...(input.notes ? { notes: input.notes.trim() } : {}),
    createdAt: now,
  };
  saveClientGraph(dataDir, { ...state, updatedAt: now, links: [...state.links, link] });
  return link;
}

/** End-dates an existing relationship link (e.g., unmerging an adult child after tax year 2025). */
export function endDateRelationship(
  dataDir: string,
  linkId: string,
  effectiveToYear: number,
  now?: string,
): RelationshipLink {
  const year = validateTaxYear(effectiveToYear, 'effectiveToYear');
  const state = loadClientGraph(dataDir);
  const existing = state.links.find((l) => l.id === linkId);
  if (!existing) fail('NOT_FOUND', `relationship link not found: "${linkId}"`);
  if (year < existing.effectiveFromYear) {
    fail('INVALID_INPUT', `effectiveToYear (${year}) cannot precede effectiveFromYear (${existing.effectiveFromYear})`);
  }
  const updated: RelationshipLink = { ...existing, effectiveToYear: year };
  const ts = now ?? new Date().toISOString();
  const links = state.links.map((l) => (l.id === linkId ? updated : l));
  saveClientGraph(dataDir, { ...state, updatedAt: ts, links });
  return updated;
}
