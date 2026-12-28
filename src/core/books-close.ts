/**
 * Books integration for year-end close, packet recording, auto-reversing accruals,
 * AJE v1 import and the CPA close-exception report. Writes stay journal events.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildAuditEnvelope, type AuditEnvelopeInput } from './audit-envelope.ts';
import type { Actor, EntryDraft, Proposal } from './books-types.ts';
import { readPeriodLockState } from './books-lock.ts';
import { parseAjeV1Payload, type AjeV1Payload } from './aje-v1.ts';
import type { Json } from './canonical.ts';
import { buildCloseExceptionReport, type CloseExceptionReport } from './close-exceptions.ts';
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
import { hashFile, toHex } from './hash.ts';
import { trialBalance } from './reports.ts';
import { serializeRedactedPacket, type PacketRedactScope } from './packet-redact.ts';
import { num, str, type Store } from './store.ts';
import {
  nextPacketPayload,
  nextSnapshotPayload,
  packetEnvelopeJson,
  readAccrualLink,
  readPacketByProposal,
  type TxnPacketRecord,
} from './txn-packet.ts';
import { isoDate, isoTimestamp } from './validate.ts';
import {
  planYearEndClose,
  profitAndLossIsClosed,
  resolveRetainedEarningsAccount,
  type YearEndClosePlan,
} from './year-end-close.ts';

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
export function attachPacket(
  host: CloseHost,
  proposalId: number,
  entryDate: string,
  citeSources: readonly string[],
  draft: EntryDraft,
  by: string,
  flags: ProposeCloseFlags,
): ReturnType<typeof nextPacketPayload> {
  const actor = host.actor(by);
  const recordedAt = isoTimestamp(host.clock());
  const missingSupport = flags.missingSupport === true || draft.cites.length === 0;
  const reverseDate = reverseDateFor(draft, flags);
  const envelope = buildAuditEnvelope({
    effectiveDate: entryDate,
    recordedAt,
    periodStatusAtEntry: periodStatus(host.store),
    actorId: actor.handle,
    actorRole: actor.kind,
    originModule: flags.audit?.originModule ?? 'sovereign-accounting',
    sourceDocHash: firstSourceHash(host, draft),
    linkedRecordIds: [`proposal:${String(proposalId)}`, ...citeSources.map((source) => `src:${source}`)],
    reviewStatus: missingSupport ? 'missing_support' : 'proposed',
    ...(flags.audit === undefined ? {} : { extra: flags.audit }),
  });
  return nextPacketPayload(host.store, {
    proposalId,
    envelope: packetEnvelopeJson(envelope),
    missingSupport,
    autoReverse: flags.autoReverse === true,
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
    lines: entry.lines.map((l) => ({
      account: l.account,
      amountCents: -BigInt(l.amountCents),
      ...(l.memo === null ? {} : { memo: l.memo }),
    })),
    cites: entry.cites.map((c) => ({
      source: c.source,
      ...(c.page === null ? {} : { page: c.page }),
      ...(c.line === null ? {} : { line: c.line }),
      ...(c.quote === null ? {} : { quote: c.quote }),
    })),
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

function closeWorkpaperSource(host: CloseHost, throughDate: string, by: string, plan: YearEndClosePlan): string {
  mkdirSync(join(host.dir, 'sources'), { recursive: true });
  const path = join(host.dir, `year-end-close-${throughDate}.txt`);
  const body = [
    `Year-end close through ${throughDate}`,
    `Net income cents: ${plan.netIncomeCents.toString()}`,
    `Retained earnings account: ${plan.retainedEarningsAccount}`,
    ...plan.lines.map((l) => `${l.account} ${l.amountCents.toString()}`),
    '',
  ].join('\n');
  writeFileSync(path, body);
  try {
    return host.addSource({ path, provenance: 'firm' }, by).displayNo;
  } catch (err) {
    const existing = host.sourceBySha256(toHex(hashFile(path).sha256));
    if (existing !== null) return existing.displayNo;
    throw err;
  }
}

/** Plan a year-end close for an arbitrary through-date. Does not lock or post. */
export function planBooksYearEndClose(
  host: CloseHost,
  input: { throughDate: string; retainedEarningsAccount?: string },
): YearEndClosePlan {
  const throughDate = isoDate(input.throughDate, 'through');
  const re = resolveRetainedEarningsAccount(host.accounts(), input.retainedEarningsAccount);
  return planYearEndClose({
    trialBalance: trialBalance(host.store, throughDate),
    throughDate,
    retainedEarningsAccount: re,
  });
}

/** Propose the closing entry (when P&L is still open) for a human to sign and post. */
export function proposeYearEndClose(
  host: CloseHost,
  input: { throughDate: string; retainedEarningsAccount?: string; source?: string },
  by: string,
): { plan: YearEndClosePlan; proposal: Proposal | null; source: string | null } {
  const actor = host.actor(by);
  if (actor.kind !== 'human') fail('NOT_ALLOWED', `${actor.handle} is registered as ${actor.kind}, not human; only humans close a year`);
  const plan = planBooksYearEndClose(host, input);
  if (plan.lines.length === 0) return { plan, proposal: null, source: input.source ?? null };
  const source = input.source ?? closeWorkpaperSource(host, plan.throughDate, by, plan);
  const draft: EntryDraft = {
    date: plan.throughDate,
    memo: `Year-end close through ${plan.throughDate}: net income ${plan.netIncomeCents.toString()} cents to ${plan.retainedEarningsAccount}`,
    kind: 'adjusting',
    lines: plan.lines.map((l) => ({ account: l.account, amountCents: l.amountCents })),
    cites: [{ source }],
    confirmBackdate: true,
  };
  return { plan, proposal: host.propose(draft, by), source };
}

function snapshotTrialBalanceJson(host: CloseHost, throughDate: string): Json {
  const tb = trialBalance(host.store, throughDate);
  return {
    asOf: tb.asOf,
    balanced: tb.balanced,
    totalDebitCents: tb.totalDebitCents.toString(),
    totalCreditCents: tb.totalCreditCents.toString(),
    rows: tb.rows.map((r) => ({
      account: r.account,
      name: r.name,
      class: r.class,
      balanceCents: r.balanceCents.toString(),
    })),
  };
}

function retainedEarningsBalance(host: CloseHost, account: string, throughDate: string): bigint {
  const row = trialBalance(host.store, throughDate).rows.find((r) => r.account === account);
  return row === undefined ? 0n : -row.balanceCents;
}

function recoveredCloseNetIncome(host: CloseHost, throughDate: string, reAccount: string): bigint {
  const row = host.store.get(
    `SELECT p.payload FROM entries e JOIN proposals p ON p.id = e.proposal_id
     WHERE e.entry_date = ? AND e.memo LIKE 'Year-end close through %' ORDER BY e.number DESC LIMIT 1`,
    throughDate,
  );
  if (!row) return 0n;
  const entry = JSON.parse(str(row.payload)) as { lines: { account: string; amountCents: string }[] };
  const reLine = entry.lines.find((l) => l.account === reAccount);
  return reLine === undefined ? 0n : -BigInt(reLine.amountCents);
}

/**
 * After the closing entry is posted (or P&L is already zero), record the milestone
 * snapshot and lock the period through the chosen date. Never runs on a calendar tick.
 */
export function finalizeYearEndClose(
  host: CloseHost,
  input: { throughDate: string; reason: string; retainedEarningsAccount?: string; closingProposalId?: number; netIncomeCents?: bigint },
  by: string,
): { snapshotId: string; closedThrough: string | null; netIncomeCents: string; retainedEarningsCents: string } {
  const actor = host.actor(by);
  if (actor.kind !== 'human') fail('NOT_ALLOWED', `${actor.handle} is registered as ${actor.kind}, not human; only humans close a year`);
  const throughDate = isoDate(input.throughDate, 'through');
  if (input.reason.trim() === '') fail('INVALID_INPUT', 'year-end close needs a non-empty reason');
  const re = resolveRetainedEarningsAccount(host.accounts(), input.retainedEarningsAccount);
  const tb = trialBalance(host.store, throughDate);
  if (!profitAndLossIsClosed(tb)) {
    fail('CONFLICT', `revenue and expense accounts are not zero as of ${throughDate}; post the closing entry first`);
  }
  if (input.closingProposalId !== undefined && postedEntryNumber(host.store, input.closingProposalId) === null) {
    fail('CONFLICT', `closing proposal:${String(input.closingProposalId)} is not posted`);
  }
  const payload = nextSnapshotPayload(host.store, {
    throughDate,
    trialBalance: snapshotTrialBalanceJson(host, throughDate),
    retainedEarningsCents: retainedEarningsBalance(host, re, throughDate).toString(),
    netIncomeCents: (input.netIncomeCents ?? recoveredCloseNetIncome(host, throughDate, re)).toString(),
    closingProposalId: input.closingProposalId ?? null,
    actorId: actor.id,
  });
  host.record(actor.id, 'milestone.snapshotted', payload.snapshotId, payload as unknown as Json);
  const lock = host.closePeriod({ throughDate, reason: input.reason }, by);
  return {
    snapshotId: payload.snapshotId,
    closedThrough: lock.closedThrough,
    netIncomeCents: payload.netIncomeCents,
    retainedEarningsCents: payload.retainedEarningsCents,
  };
}

/** Import CPA-approved AJE v1 payloads as tagged proposals (packets). */
export function importAjeV1(host: CloseHost, raw: unknown, by: string, fallbackSource: string): Proposal[] {
  const payload: AjeV1Payload = parseAjeV1Payload(raw);
  return payload.ajes.map((aje) => {
    const cites = aje.cites.length > 0 ? aje.cites : [{ source: fallbackSource }];
    const draft: EntryDraft = {
      date: aje.date,
      memo: aje.memo,
      kind: 'adjusting',
      lines: aje.lines.map((l) => ({
        account: l.account,
        amountCents: BigInt(l.amountCents),
        ...(l.memo === undefined ? {} : { memo: l.memo }),
      })),
      cites,
      confirmBackdate: true,
      missingSupport: cites.length === 0,
      audit: {
        originModule: 'sovereign-workpapers',
        ...(payload.clientId === null ? {} : { clientId: payload.clientId }),
        ...(payload.engagementId === null ? {} : { engagementId: payload.engagementId }),
        linkedRecordIds: [`aje:${aje.id}`],
      },
    };
    return host.propose(draft, by);
  });
}

/** CPA close-exception report as of the books clock. */
export function booksCloseExceptions(host: CloseHost): CloseExceptionReport {
  return buildCloseExceptionReport(host.store, isoTimestamp(host.clock()));
}

/** PII-redacted packet or report for BYOK model context. */
export function redactForModel(value: Json, scope: PacketRedactScope = {}): Json {
  return serializeRedactedPacket(value, scope);
}

/** Read the packet attached to a proposal. */
export function booksPacket(store: Store, proposalId: number): TxnPacketRecord | null {
  return readPacketByProposal(store, proposalId);
}
