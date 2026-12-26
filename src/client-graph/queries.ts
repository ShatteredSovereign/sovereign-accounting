/**
 * Tax-year household (dependent merge/unmerge) and multi-tiered consolidated
 * business / K-1 ownership queries over the client relationship graph.
 */
import { fail } from '../core/errors.ts';
import {
  BUSINESS_KINDS,
  isLinkActiveInYear,
  normalizeOwnershipEdge,
  roundOwnershipPct,
  validateTaxYear,
} from './relationships.ts';
import { loadClientGraph } from './store.ts';
import type {
  ClientGraphState,
  ClientRecord,
  ConsolidatedGroupView,
  HouseholdTaxYearView,
  OwnershipFlowEdge,
  RelationshipLink,
} from './types.ts';

function clientMap(state: ClientGraphState): ReadonlyMap<string, ClientRecord> {
  return new Map(state.clients.map((c) => [c.uuid, c]));
}

function dependentUuidForParent(link: RelationshipLink, parentUuid: string): string | null {
  if (link.kind === 'parent_of' && link.fromClientUuid === parentUuid) return link.toClientUuid;
  if (link.kind === 'dependent_of' && link.toClientUuid === parentUuid) return link.fromClientUuid;
  return null;
}

/** Returns the active household (parent + merged dependents) for a specific tax year. */
export function getHouseholdForTaxYear(
  dataDir: string,
  parentClientUuid: string,
  taxYear: number,
): HouseholdTaxYearView {
  const year = validateTaxYear(taxYear, 'taxYear');
  const state = loadClientGraph(dataDir);
  const byId = clientMap(state);
  const parent = byId.get(parentClientUuid);
  if (!parent) fail('NOT_FOUND', `parent client not found: "${parentClientUuid}"`);

  const activeLinks: RelationshipLink[] = [];
  const depUuids = new Set<string>();
  for (const l of state.links) {
    if (!isLinkActiveInYear(l, year)) continue;
    const depUuid = dependentUuidForParent(l, parentClientUuid);
    if (!depUuid) continue;
    activeLinks.push(l);
    depUuids.add(depUuid);
  }
  const dependents = [...depUuids].map((u) => byId.get(u)).filter((c): c is ClientRecord => c !== undefined);
  return { parent, taxYear: year, dependents, links: activeLinks };
}

/** Returns true when a client is NOT merged as a dependent into any parent return for taxYear. */
export function isStandaloneTaxpayer(dataDir: string, clientUuid: string, taxYear: number): boolean {
  const year = validateTaxYear(taxYear, 'taxYear');
  const state = loadClientGraph(dataDir);
  if (!state.clients.some((c) => c.uuid === clientUuid)) fail('NOT_FOUND', `client not found: "${clientUuid}"`);
  return !state.links.some(
    (l) =>
      isLinkActiveInYear(l, year) &&
      ((l.kind === 'dependent_of' && l.fromClientUuid === clientUuid) ||
        (l.kind === 'parent_of' && l.toClientUuid === clientUuid)),
  );
}

interface BfsNode {
  readonly uuid: string;
  readonly mult: number;
  readonly depth: number;
}

interface TraversalAcc {
  readonly edges: OwnershipFlowEdge[];
  readonly effectiveByUuid: Record<string, number>;
  readonly included: Set<string>;
  readonly queue: BfsNode[];
}

function expandOwnerNode(curr: BfsNode, activeBiz: readonly RelationshipLink[], acc: TraversalAcc): void {
  for (const l of activeBiz) {
    const edge = normalizeOwnershipEdge(l);
    if (edge.ownerUuid !== curr.uuid) continue;
    const pct = l.ownershipPct ?? 0;
    const effPct = roundOwnershipPct(curr.mult * pct);
    acc.edges.push({
      linkId: l.id,
      ownerUuid: edge.ownerUuid,
      entityUuid: edge.entityUuid,
      kind: l.kind as OwnershipFlowEdge['kind'],
      ownershipPct: pct,
      effectiveOwnershipPct: effPct,
      depth: curr.depth + 1,
    });
    acc.included.add(edge.entityUuid);
    const prev = Object.hasOwn(acc.effectiveByUuid, edge.entityUuid) ? (acc.effectiveByUuid[edge.entityUuid] ?? 0) : 0;
    acc.effectiveByUuid[edge.entityUuid] = roundOwnershipPct(prev + effPct);
    acc.queue.push({ uuid: edge.entityUuid, mult: curr.mult * (pct / 100), depth: curr.depth + 1 });
  }
}

/** Queries the multi-tiered consolidated business & K-1 ownership hierarchy for a tax year. */
export function getConsolidatedGroupForTaxYear(
  dataDir: string,
  rootClientUuid: string,
  taxYear: number,
): ConsolidatedGroupView {
  const year = validateTaxYear(taxYear, 'taxYear');
  const state = loadClientGraph(dataDir);
  const byId = clientMap(state);
  const root = byId.get(rootClientUuid);
  if (!root) fail('NOT_FOUND', `root client not found: "${rootClientUuid}"`);

  const activeBiz = state.links.filter((l) => BUSINESS_KINDS.has(l.kind) && isLinkActiveInYear(l, year));
  const acc: TraversalAcc = {
    edges: [],
    effectiveByUuid: Object.create(null) as Record<string, number>,
    included: new Set<string>([rootClientUuid]),
    queue: [{ uuid: rootClientUuid, mult: 1, depth: 0 }],
  };
  while (acc.queue.length > 0) {
    const curr = acc.queue.shift();
    if (curr === undefined) break;
    expandOwnerNode(curr, activeBiz, acc);
  }
  const entities = [...acc.included].map((u) => byId.get(u)).filter((c): c is ClientRecord => c !== undefined);
  return { root, taxYear: year, entities, edges: acc.edges, effectiveOwnershipByUuid: acc.effectiveByUuid };
}
