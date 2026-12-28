/**
 * Atomic Transaction Packet persistence helpers. Packets bind every debit/credit
 * leg of an entry to its support-doc stack under one immutable `txn_packet_id`.
 */
import { envelopeFromJson, envelopeToJson, type AuditEnvelope } from './audit-envelope.ts';
import { canonicalize, type Json } from './canonical.ts';
import { fail } from './errors.ts';
import { num, str, type Store } from './store.ts';

/** Format a sequential packet id as PKT-0001. */
export function formatPacketId(id: number): string {
  return `PKT-${String(id).padStart(4, '0')}`;
}

/** Format a sequential milestone snapshot id as MS-0001. */
export function formatSnapshotId(id: number): string {
  return `MS-${String(id).padStart(4, '0')}`;
}

/** Stored packet row plus parsed envelope. */
export interface TxnPacketRecord {
  readonly id: number;
  readonly packetId: string;
  readonly proposalId: number;
  readonly envelope: AuditEnvelope;
  readonly missingSupport: boolean;
  readonly autoReverse: boolean;
  readonly reverseDate: string | null;
  readonly originModule: string;
}

/** Packet payload stored on the proposal.created journal event. */
export interface PacketRecordedPayload {
  readonly id: number;
  readonly packetId: string;
  readonly proposalId: number;
  readonly envelope: Json;
  readonly missingSupport: boolean;
  readonly autoReverse: boolean;
  readonly reverseDate: string | null;
  readonly originModule: string;
}

/** Payload written with a `milestone.snapshotted` journal event. */
export interface MilestoneSnapshotPayload {
  readonly id: number;
  readonly snapshotId: string;
  readonly throughDate: string;
  readonly trialBalance: Json;
  readonly retainedEarningsCents: string;
  readonly netIncomeCents: string;
  readonly closingProposalId: number | null;
  readonly actorId: number;
}

/** Payload written with an `accrual.reversal.staged` journal event. */
export interface AccrualReversalPayload {
  readonly id: number;
  readonly originalProposalId: number;
  readonly reversalProposalId: number;
  readonly reverseDate: string;
}

/** Insert the packet row for a just-recorded journal event. */
export function applyPacketRecorded(store: Store, seq: number, payload: PacketRecordedPayload): void {
  store.run(
    `INSERT INTO txn_packets(id, packet_id, proposal_id, envelope, missing_support, auto_reverse, reverse_date, origin_module, journal_seq)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    payload.id, payload.packetId, payload.proposalId, canonicalize(payload.envelope),
    payload.missingSupport ? 1 : 0, payload.autoReverse ? 1 : 0, payload.reverseDate, payload.originModule, seq,
  );
}

/** Insert a milestone snapshot row. */
export function applyMilestoneSnapshot(store: Store, seq: number, ts: string, payload: MilestoneSnapshotPayload): void {
  store.run(
    `INSERT INTO milestone_snapshots(id, snapshot_id, through_date, trial_balance, retained_earnings_cents, net_income_cents, closing_proposal_id, actor_id, recorded_at, journal_seq)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    payload.id, payload.snapshotId, payload.throughDate, canonicalize(payload.trialBalance),
    payload.retainedEarningsCents, payload.netIncomeCents, payload.closingProposalId, payload.actorId, ts, seq,
  );
}

/** Insert an auto-reversal link row. */
export function applyAccrualReversal(store: Store, seq: number, payload: AccrualReversalPayload): void {
  store.run(
    `INSERT INTO accrual_reversal_links(id, original_proposal_id, reversal_proposal_id, reverse_date, journal_seq)
     VALUES (?, ?, ?, ?, ?)`,
    payload.id, payload.originalProposalId, payload.reversalProposalId, payload.reverseDate, seq,
  );
}

function mapPacketRow(row: { [key: string]: unknown }): TxnPacketRecord {
  return {
    id: num(row.id as never),
    packetId: str(row.packet_id as never),
    proposalId: num(row.proposal_id as never),
    envelope: envelopeFromJson(JSON.parse(str(row.envelope as never)) as Json),
    missingSupport: num(row.missing_support as never) === 1,
    autoReverse: num(row.auto_reverse as never) === 1,
    reverseDate: row.reverse_date === null || row.reverse_date === undefined ? null : str(row.reverse_date as never),
    originModule: str(row.origin_module as never),
  };
}

/** Read the packet for a proposal, or null when the proposal predates packets. */
export function readPacketByProposal(store: Store, proposalId: number): TxnPacketRecord | null {
  const row = store.get('SELECT * FROM txn_packets WHERE proposal_id = ?', proposalId);
  return row === undefined ? null : mapPacketRow(row);
}

/** Read a packet by its public PKT- id. */
export function readPacketById(store: Store, packetId: string): TxnPacketRecord {
  const row = store.get('SELECT * FROM txn_packets WHERE packet_id = ?', packetId);
  if (!row) fail('NOT_FOUND', `no packet ${packetId}`);
  return mapPacketRow(row);
}

function nextTableId(store: Store, table: string): number {
  const row = store.get(`SELECT COALESCE(max(id), 0) + 1 AS n FROM ${table}`);
  return num(row?.n);
}

/** Next packet payload for a proposal, using the next sequential id. */
export function nextPacketPayload(store: Store, input: Omit<PacketRecordedPayload, 'id' | 'packetId'>): PacketRecordedPayload {
  const id = nextTableId(store, 'txn_packets');
  return { id, packetId: formatPacketId(id), ...input };
}

/** Next milestone snapshot payload. */
export function nextSnapshotPayload(store: Store, input: Omit<MilestoneSnapshotPayload, 'id' | 'snapshotId'>): MilestoneSnapshotPayload {
  const id = nextTableId(store, 'milestone_snapshots');
  return { id, snapshotId: formatSnapshotId(id), ...input };
}

/** Envelope JSON for a packet payload. */
export function packetEnvelopeJson(envelope: AuditEnvelope): Json {
  return envelopeToJson(envelope);
}

/** Latest milestone snapshot, or null when none has been recorded. */
export function latestMilestoneSnapshot(store: Store): {
  readonly snapshotId: string;
  readonly throughDate: string;
  readonly recordedAt: string;
  readonly retainedEarningsCents: bigint;
  readonly netIncomeCents: bigint;
} | null {
  const row = store.get('SELECT snapshot_id, through_date, recorded_at, retained_earnings_cents, net_income_cents FROM milestone_snapshots ORDER BY id DESC LIMIT 1');
  if (!row) return null;
  return {
    snapshotId: str(row.snapshot_id),
    throughDate: str(row.through_date),
    recordedAt: str(row.recorded_at),
    retainedEarningsCents: BigInt(str(row.retained_earnings_cents)),
    netIncomeCents: BigInt(str(row.net_income_cents)),
  };
}

/** All milestone snapshots, oldest first. */
export function listMilestoneSnapshots(store: Store): readonly {
  readonly snapshotId: string;
  readonly throughDate: string;
  readonly recordedAt: string;
  readonly journalSeq: number;
  readonly retainedEarningsCents: bigint;
}[] {
  return store.all('SELECT snapshot_id, through_date, recorded_at, journal_seq, retained_earnings_cents FROM milestone_snapshots ORDER BY id').map((row) => ({
    snapshotId: str(row.snapshot_id),
    throughDate: str(row.through_date),
    recordedAt: str(row.recorded_at),
    journalSeq: num(row.journal_seq),
    retainedEarningsCents: BigInt(str(row.retained_earnings_cents)),
  }));
}

/** Accrual reversal staged for an original proposal, if any. */
export function readAccrualLink(store: Store, originalProposalId: number): AccrualReversalPayload | null {
  const row = store.get('SELECT * FROM accrual_reversal_links WHERE original_proposal_id = ?', originalProposalId);
  if (!row) return null;
  return {
    id: num(row.id),
    originalProposalId: num(row.original_proposal_id),
    reversalProposalId: num(row.reversal_proposal_id),
    reverseDate: str(row.reverse_date),
  };
}
