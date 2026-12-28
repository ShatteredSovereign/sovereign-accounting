/**
 * Books integration for packet recording and auto-reversing accruals.
 * Writes stay journal events.
 */
import { envelopeToJson, buildAuditEnvelope, type AuditEnvelopeInput } from './audit-envelope.ts';
import type { Actor, EntryDraft, Proposal } from './books-types.ts';
import { readPeriodLockState } from './books-lock.ts';
import type { Json } from './canonical.ts';
import {
  assertDateGuardrailsConfirmed,
  evaluateDateGuardrails,
  firstDayOfNextPeriod,
  type CloseGuardrailOptions,
  type DateGuardrailWarning,
} from './close-guardrails.ts';
import { fail } from './errors.ts';
import type { EventType } from './events.ts';
import { nextId } from './events.ts';
import { num, str, type Store } from './store.ts';
import {
  nextPacketPayload,
  readAccrualLink,
  readPacketByProposal,
  type TxnPacketRecord,
} from './txn-packet.ts';
import { isoDate, isoTimestamp } from './validate.ts';

type RecordFn = (actorId: number, type: EventType, ref: string, payload: Json) => void;

/** Host surface Books exposes to close and packet helpers. */
export interface CloseHost {
  readonly store: Store;
  readonly dir: string;
  readonly clock: () => string;
  readonly guardrails: CloseGuardrailOptions;
  actor(handle: string): Actor;
  record: RecordFn;
  propose(draft: EntryDraft, by: string): Proposal;
  addSource(input: { path: string; provenance?: 'client' | 'firm' | 'third_party' | 'agent_derived' }, by: string): { displayNo: string; sha256: string };
  source(displayNo: string): { displayNo: string; sha256: string };
  sourceBySha256(hex: string): { displayNo: string; sha256: string } | null;
  accounts(): readonly { number: string; name: string; class: string }[];
  closePeriod(input: { throughDate: string; reason: string }, by: string): { closedThrough: string | null };
}

/** Extra propose-time flags that do not change the signed entry content hash. */
export interface ProposeCloseFlags {
  readonly autoReverse?: boolean;
  readonly reverseDate?: string;
  readonly confirmBackdate?: boolean;
  readonly missingSupport?: boolean;
  readonly audit?: AuditEnvelopeInput;
}

/** Inputs needed to bind a new proposal to an atomic packet. */
export interface AttachPacketInput {
  readonly proposalId: number;
  readonly entryDate: string;
  readonly citeSources: readonly string[];
  readonly draft: EntryDraft;
  readonly by: string;
  readonly flags: ProposeCloseFlags;
}

/** Result of recording a packet beside a new proposal. */
export interface PacketAttachResult {
  readonly packet: TxnPacketRecord;
  readonly warnings: readonly DateGuardrailWarning[];
}

function periodStatus(store: Store): string {
  const closed = readPeriodLockState(store).closedThrough;
  return closed === null ? 'open' : `closedThrough:${closed}`;
}

function firstSourceHash(host: CloseHost, draft: EntryDraft): string | null {
  const first = draft.cites[0];
  if (first === undefined) return null;
  return host.source(first.source).sha256;
}

function reverseDateFor(draft: EntryDraft, flags: ProposeCloseFlags): string | null {
  if (flags.autoReverse !== true) return null;
  if (draft.kind === 'reversing') fail('INVALID_INPUT', 'a reversing entry cannot itself auto-reverse');
  const date = flags.reverseDate === undefined ? firstDayOfNextPeriod(draft.date) : isoDate(flags.reverseDate, 'reverseDate');
  if (date <= isoDate(draft.date, 'entry date')) fail('INVALID_INPUT', 'reverseDate must be after the accrual date');
  return date;
}

/** Evaluate date guardrails and refuse when strict mode requires confirmation. */
export function checkProposeGuardrails(
  host: CloseHost,
  draft: EntryDraft,
  flags: ProposeCloseFlags,
): ReturnType<typeof evaluateDateGuardrails> {
  const recordedAt = isoTimestamp(host.clock());
  const result = evaluateDateGuardrails({
    effectiveDate: draft.date,
    recordedAt,
    ...(host.guardrails.graceDays === undefined ? {} : { graceDays: host.guardrails.graceDays }),
  });
  assertDateGuardrailsConfirmed(result, {
    strict: host.guardrails.strict === true,
    confirmBackdate: flags.confirmBackdate === true,
  });
  if (draft.memo.trim() === '') fail('INVALID_INPUT', 'audit-level entries need a non-empty memo');
  return result;
}

/** Build the atomic packet payload that rides with proposal.created. */
export function attachPacket(host: CloseHost, input: AttachPacketInput): ReturnType<typeof nextPacketPayload> {
  const actor = host.actor(input.by);
  const recordedAt = isoTimestamp(host.clock());
  const missingSupport = input.flags.missingSupport === true || input.draft.cites.length === 0;
  const reverseDate = reverseDateFor(input.draft, input.flags);
  const envelope = buildAuditEnvelope({
    effectiveDate: input.entryDate,
    recordedAt,
    periodStatusAtEntry: periodStatus(host.store),
    actorId: actor.handle,
    actorRole: actor.kind,
    originModule: input.flags.audit?.originModule ?? 'sovereign-accounting',
    sourceDocHash: firstSourceHash(host, input.draft),
    linkedRecordIds: [`proposal:${String(input.proposalId)}`, ...input.citeSources.map((source) => `src:${source}`)],
    reviewStatus: missingSupport ? 'missing_support' : 'proposed',
    ...(input.flags.audit === undefined ? {} : { extra: input.flags.audit }),
  });
  return nextPacketPayload(host.store, {
    proposalId: input.proposalId,
    envelope: envelopeToJson(envelope),
    missingSupport,
    autoReverse: input.flags.autoReverse === true,
    reverseDate,
    originModule: envelope.origin_module,
  });
}

/** Read the packet after the proposal.created event has been applied. */
export function readAttachedPacket(store: Store, proposalId: number, warnings: readonly DateGuardrailWarning[]): PacketAttachResult {
  const packet = readPacketByProposal(store, proposalId);
  if (packet === null) fail('SCHEMA', 'packet was not recorded');
  return { packet, warnings };
}

function postedEntryNumber(store: Store, proposalId: number): number | null {
  const row = store.get('SELECT number FROM entries WHERE proposal_id = ?', proposalId);
  return row === undefined ? null : num(row.number);
}

function optionalMemo(memo: string | null): { memo?: string } {
  return memo === null ? {} : { memo };
}

function reversalLines(lines: { account: string; amountCents: string; memo: string | null }[]): EntryDraft['lines'] {
  return lines.map((l) => ({ account: l.account, amountCents: -BigInt(l.amountCents), ...optionalMemo(l.memo) }));
}

function reversalCites(cites: { source: string; page: number | null; line: number | null; quote: string | null }[]): EntryDraft['cites'] {
  return cites.map((c) => ({
    source: c.source,
    ...(c.page === null ? {} : { page: c.page }),
    ...(c.line === null ? {} : { line: c.line }),
    ...(c.quote === null ? {} : { quote: c.quote }),
  }));
}

function reversalDraftFromProposal(host: CloseHost, proposalId: number, reverseDate: string): EntryDraft {
  const row = host.store.get('SELECT payload FROM proposals WHERE id = ?', proposalId);
  if (!row) fail('NOT_FOUND', `no proposal:${String(proposalId)}`);
  const entry = JSON.parse(str(row.payload)) as {
    memo: string;
    lines: { account: string; amountCents: string; memo: string | null }[];
    cites: { source: string; page: number | null; line: number | null; quote: string | null }[];
  };
  const number = postedEntryNumber(host.store, proposalId);
  if (number === null) fail('CONFLICT', `proposal:${String(proposalId)} is not posted`);
  return {
    date: reverseDate,
    memo: `Auto-reverse je:${String(number)}: ${entry.memo}`,
    kind: 'reversing',
    reversesEntry: number,
    lines: reversalLines(entry.lines),
    cites: reversalCites(entry.cites),
  };
}

/** After posting, stage the linked reversing proposal for an auto-reverse accrual. */
export function stageAutoReversal(host: CloseHost, proposalId: number, by: string): Proposal | null {
  const packet = readPacketByProposal(host.store, proposalId);
  if (packet === null || !packet.autoReverse || packet.reverseDate === null) return null;
  if (readAccrualLink(host.store, proposalId) !== null) return null;
  const draft = reversalDraftFromProposal(host, proposalId, packet.reverseDate);
  const reversal = host.propose(draft, by);
  const actor = host.actor(by);
  const payload = {
    id: nextId(host.store, 'accrual_reversal_links'),
    originalProposalId: proposalId,
    reversalProposalId: reversal.id,
    reverseDate: packet.reverseDate,
  };
  host.record(actor.id, 'accrual.reversal.staged', `proposal:${String(proposalId)}`, payload);
  return reversal;
}
