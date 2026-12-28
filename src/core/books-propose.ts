/**
 * Propose-time packet binding for Books. Split from the close API so each
 * module stays within the repository fan-out warning line.
 */
import { asJournalJson, type Json } from './canonical.ts';
import { checkDraft, type QuoteCache } from './books-draft.ts';
import { assertBooksPeriodAllows } from './books-lock.ts';
import type { Actor, EntryDraft, Proposal } from './books-types.ts';
import {
  attachPacket,
  checkProposeGuardrails,
  readAttachedPacket,
  stageAutoReversal,
  type CloseHost,
  type ProposeCloseFlags,
} from './books-close.ts';
import type { CloseGuardrailOptions } from './close-guardrails.ts';
import type { EventType, ProposalPayload } from './events.ts';
import { nextId } from './events.ts';
import type { Store } from './store.ts';

/** Mutable Books fields the close helpers need without importing the Books class. */
export interface BooksCloseSurface {
  readonly store: Store;
  readonly dir: string;
  readonly clock: () => string;
  readonly guardrails: CloseGuardrailOptions;
  quoteCache: QuoteCache | null;
  setQuoteCache(value: QuoteCache | null): void;
  actor(handle: string): Actor;
  record(actorId: number, type: EventType, ref: string, payload: Json): void;
  propose(draft: EntryDraft, by: string): Proposal;
  proposal(id: number): Proposal;
  addSource(input: { path: string; provenance?: 'client' | 'firm' | 'third_party' | 'agent_derived' }, by: string): { displayNo: string; sha256: string };
  source(displayNo: string): { displayNo: string; sha256: string };
  sourceBySha256(hex: string): { displayNo: string; sha256: string } | null;
  accounts(): readonly { number: string; name: string; class: string }[];
  closePeriod(input: { throughDate: string; reason: string }, by: string): { closedThrough: string | null };
}

/** Build the close host from a Books surface. */
export function closeHostOf(surface: BooksCloseSurface): CloseHost {
  return {
    store: surface.store,
    dir: surface.dir,
    clock: surface.clock,
    guardrails: surface.guardrails,
    actor: (handle) => surface.actor(handle),
    record: (id, type, ref, payload) => { surface.record(id, type, ref, payload); },
    propose: (draft, by) => surface.propose(draft, by),
    addSource: (input, by) => surface.addSource(input, by),
    source: (displayNo) => surface.source(displayNo),
    sourceBySha256: (hex) => surface.sourceBySha256(hex),
    accounts: () => surface.accounts(),
    closePeriod: (input, by) => surface.closePeriod(input, by),
  };
}

function proposeFlags(draft: EntryDraft): ProposeCloseFlags {
  return {
    ...(draft.autoReverse === undefined ? {} : { autoReverse: draft.autoReverse }),
    ...(draft.reverseDate === undefined ? {} : { reverseDate: draft.reverseDate }),
    ...(draft.confirmBackdate === undefined ? {} : { confirmBackdate: draft.confirmBackdate }),
    ...(draft.missingSupport === undefined ? {} : { missingSupport: draft.missingSupport }),
    ...(draft.audit === undefined ? {} : { audit: draft.audit }),
  };
}

/** Propose an entry and bind it to an atomic packet. */
export function proposeWithPacket(surface: BooksCloseSurface, draft: EntryDraft, by: string): Proposal {
  const actor = surface.actor(by);
  const flags = proposeFlags(draft);
  const guard = checkProposeGuardrails(closeHostOf(surface), draft, flags);
  const draftCtx = { store: surface.store, dir: surface.dir, quoteCache: surface.quoteCache };
  const entry = checkDraft(draftCtx, draft);
  surface.setQuoteCache(draftCtx.quoteCache);
  assertBooksPeriodAllows(surface.store, entry.date, entry.kind);
  const proposalId = nextId(surface.store, 'proposals');
  const packet = attachPacket(closeHostOf(surface), {
    proposalId,
    entryDate: entry.date,
    citeSources: entry.cites.map((c) => c.source),
    draft,
    by,
    flags,
  });
  const payload: ProposalPayload = { id: proposalId, kind: 'entry', entry, proposedBy: actor.id, packet };
  surface.record(actor.id, 'proposal.created', `proposal:${String(payload.id)}`, asJournalJson(payload));
  const attached = readAttachedPacket(surface.store, proposalId, guard.warnings);
  return { ...surface.proposal(proposalId), packetId: attached.packet.packetId, dateWarnings: attached.warnings };
}

/** Stage an auto-reversal after a successful post. */
export function stagePostedReversal(surface: BooksCloseSurface, proposalId: number, by: string): void {
  stageAutoReversal(closeHostOf(surface), proposalId, by);
}
