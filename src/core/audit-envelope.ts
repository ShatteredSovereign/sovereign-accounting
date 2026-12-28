/**
 * Shared audit, permissions and provenance metadata envelope attached to every
 * Atomic Transaction Packet. Fields stay snake_case so CPA exports and BYOK
 * model context share one stable contract.
 */
import type { Json } from './canonical.ts';
import { fail } from './errors.ts';

/** Review lifecycle of a packet at the moment it was recorded. */
export type PacketReviewStatus = 'proposed' | 'posted' | 'reversed' | 'missing_support';

/** Reusable provenance envelope bound to one `txn_packet_id`. */
export interface AuditEnvelope {
  readonly effective_date: string;
  readonly recorded_at: string;
  readonly period_status_at_entry: string;
  readonly actor_id: string;
  readonly seat_id: string | null;
  readonly actor_role: string;
  readonly permission_tier: string | null;
  readonly authorized_by_seat_id: string | null;
  readonly auth_scope: string | null;
  readonly client_id: string | null;
  readonly engagement_id: string | null;
  readonly owner_seat_id: string | null;
  readonly billable_flag: boolean;
  readonly origin_module: string;
  readonly source_doc_hash: string | null;
  readonly import_batch_id: string | null;
  readonly linked_record_ids: readonly string[];
  readonly supersedes_id: string | null;
  readonly review_status: PacketReviewStatus;
  readonly milestone_snapshot_id: string | null;
}

/** Optional caller-supplied envelope fields. Unknown keys are ignored. */
export interface AuditEnvelopeInput {
  readonly seatId?: string;
  readonly actorRole?: string;
  readonly permissionTier?: string;
  readonly authorizedBySeatId?: string;
  readonly authScope?: string;
  readonly clientId?: string;
  readonly engagementId?: string;
  readonly ownerSeatId?: string;
  readonly billableFlag?: boolean;
  readonly originModule?: string;
  readonly sourceDocHash?: string;
  readonly importBatchId?: string;
  readonly linkedRecordIds?: readonly string[];
  readonly supersedesId?: string;
  readonly reviewStatus?: PacketReviewStatus;
  readonly milestoneSnapshotId?: string;
}

const REVIEW_STATUSES = new Set<string>(['proposed', 'posted', 'reversed', 'missing_support']);

function optionalId(value: string | undefined): string | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function reviewStatus(value: string | undefined, fallback: PacketReviewStatus): PacketReviewStatus {
  if (value === undefined) return fallback;
  if (!REVIEW_STATUSES.has(value)) fail('INVALID_INPUT', `unknown review_status "${value}"`);
  return value as PacketReviewStatus;
}

/** Builds a complete envelope, filling unused permission fields with null. */
export function buildAuditEnvelope(input: {
  readonly effectiveDate: string;
  readonly recordedAt: string;
  readonly periodStatusAtEntry: string;
  readonly actorId: string;
  readonly actorRole: string;
  readonly originModule: string;
  readonly sourceDocHash: string | null;
  readonly linkedRecordIds: readonly string[];
  readonly reviewStatus: PacketReviewStatus;
  readonly extra?: AuditEnvelopeInput;
}): AuditEnvelope {
  const extra = input.extra ?? {};
  return {
    effective_date: input.effectiveDate,
    recorded_at: input.recordedAt,
    period_status_at_entry: input.periodStatusAtEntry,
    actor_id: input.actorId,
    seat_id: optionalId(extra.seatId),
    actor_role: extra.actorRole?.trim() || input.actorRole,
    permission_tier: optionalId(extra.permissionTier),
    authorized_by_seat_id: optionalId(extra.authorizedBySeatId),
    auth_scope: optionalId(extra.authScope),
    client_id: optionalId(extra.clientId),
    engagement_id: optionalId(extra.engagementId),
    owner_seat_id: optionalId(extra.ownerSeatId),
    billable_flag: extra.billableFlag === true,
    origin_module: extra.originModule?.trim() || input.originModule,
    source_doc_hash: extra.sourceDocHash ?? input.sourceDocHash,
    import_batch_id: optionalId(extra.importBatchId),
    linked_record_ids: extra.linkedRecordIds ?? input.linkedRecordIds,
    supersedes_id: optionalId(extra.supersedesId),
    review_status: reviewStatus(extra.reviewStatus, input.reviewStatus),
    milestone_snapshot_id: optionalId(extra.milestoneSnapshotId),
  };
}

/** Canonical JSON object for journal payloads (nulls kept, never undefined). */
export function envelopeToJson(envelope: AuditEnvelope): Json {
  return {
    effective_date: envelope.effective_date,
    recorded_at: envelope.recorded_at,
    period_status_at_entry: envelope.period_status_at_entry,
    actor_id: envelope.actor_id,
    seat_id: envelope.seat_id,
    actor_role: envelope.actor_role,
    permission_tier: envelope.permission_tier,
    authorized_by_seat_id: envelope.authorized_by_seat_id,
    auth_scope: envelope.auth_scope,
    client_id: envelope.client_id,
    engagement_id: envelope.engagement_id,
    owner_seat_id: envelope.owner_seat_id,
    billable_flag: envelope.billable_flag,
    origin_module: envelope.origin_module,
    source_doc_hash: envelope.source_doc_hash,
    import_batch_id: envelope.import_batch_id,
    linked_record_ids: [...envelope.linked_record_ids],
    supersedes_id: envelope.supersedes_id,
    review_status: envelope.review_status,
    milestone_snapshot_id: envelope.milestone_snapshot_id,
  };
}

function jsonText(value: Json | undefined, fallback: string): string {
  return typeof value === 'string' ? value : fallback;
}

function jsonTextOrNull(value: Json | undefined): string | null {
  return typeof value === 'string' ? value : null;
}

function jsonStringList(value: Json | undefined): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

/** Parses a stored envelope JSON object back into the typed contract. */
export function envelopeFromJson(raw: Json): AuditEnvelope {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    fail('SCHEMA', 'audit envelope must be a JSON object');
  }
  return {
    effective_date: jsonText(raw.effective_date, ''),
    recorded_at: jsonText(raw.recorded_at, ''),
    period_status_at_entry: jsonText(raw.period_status_at_entry, 'open'),
    actor_id: jsonText(raw.actor_id, ''),
    seat_id: jsonTextOrNull(raw.seat_id),
    actor_role: jsonText(raw.actor_role, ''),
    permission_tier: jsonTextOrNull(raw.permission_tier),
    authorized_by_seat_id: jsonTextOrNull(raw.authorized_by_seat_id),
    auth_scope: jsonTextOrNull(raw.auth_scope),
    client_id: jsonTextOrNull(raw.client_id),
    engagement_id: jsonTextOrNull(raw.engagement_id),
    owner_seat_id: jsonTextOrNull(raw.owner_seat_id),
    billable_flag: raw.billable_flag === true,
    origin_module: jsonText(raw.origin_module, 'sovereign-accounting'),
    source_doc_hash: jsonTextOrNull(raw.source_doc_hash),
    import_batch_id: jsonTextOrNull(raw.import_batch_id),
    linked_record_ids: jsonStringList(raw.linked_record_ids),
    supersedes_id: jsonTextOrNull(raw.supersedes_id),
    review_status: reviewStatus(typeof raw.review_status === 'string' ? raw.review_status : undefined, 'proposed'),
    milestone_snapshot_id: jsonTextOrNull(raw.milestone_snapshot_id),
  };
}
