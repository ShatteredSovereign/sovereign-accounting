/**
 * Client-Level ACLs, Inline Owner Permission Drawer, 1-Click Staff Access Requests,
 * Hash-Chained Client-Access Audit Log, and Deterministic Snooping Alerts.
 */

/** Schema version for persisted client ACL state. */
export const ACL_SCHEMA_VERSION = 'sovereign.client-acl.v1' as const;

/** Genesis hash for the client-access audit log chain. */
export const ACL_AUDIT_GENESIS = '0'.repeat(64);

/** Per-client access tier. */
export type ClientAccessTier = 'standard' | 'assigned_only' | 'partner_only';

/** Grant duration/scope chosen by an owner/partner when approving an access request. */
export type AccessGrantScope = 'session' | '24h' | 'client' | 'permanent';

/** Recorded action kinds in the hash-chained client-access audit log. */
export type ClientAccessAction = 'view' | 'export' | 'edit' | 'denied' | 'grant' | 'revoke';

/** Per-client ACL policy. */
export interface ClientAclPolicy {
  readonly clientId: string;
  readonly tier: ClientAccessTier;
  readonly signingPartnerSeatId?: string;
  readonly assignedSeatIds: readonly string[];
  readonly updatedAt: string;
  readonly updatedBySeatId: string;
}

/** Temporary or scoped access grant issued by a partner/owner. */
export interface TemporaryAccessGrant {
  readonly grantId: string;
  readonly seatId: string;
  readonly clientId: string;
  readonly scope: AccessGrantScope;
  readonly grantedBySeatId: string;
  readonly grantedAt: string;
  readonly expiresAt: string | null;
  readonly reason: string;
  readonly active: boolean;
}

/** Staff 1-click access request record. */
export interface AccessRequestRecord {
  readonly requestId: string;
  readonly seatId: string;
  readonly seatName: string;
  readonly clientId: string;
  readonly reason: string;
  readonly status: 'pending' | 'approved' | 'denied';
  readonly requestedAt: string;
  readonly decidedAt: string | null;
  readonly decidedBySeatId: string | null;
  readonly grantedScope: AccessGrantScope | null;
}

/** Hash-chained client-access audit log entry with workstation hostname attribution. */
export interface ClientAccessAuditEntry {
  readonly seq: number;
  readonly timestamp: string;
  readonly seatId: string;
  readonly workstation: string;
  readonly clientId: string;
  readonly action: ClientAccessAction;
  readonly detail: string;
  readonly prevHash: string;
  readonly hash: string;
}

/** Deterministic snooping alert classifications. */
export type SnoopingAlertKind =
  | 'unassigned_client_access'
  | 'repeated_denied_attempts'
  | 'unrelated_client_burst';

/** Snooping alert generated from the client-access audit trail. */
export interface SnoopingAlert {
  readonly alertId: string;
  readonly kind: SnoopingAlertKind;
  readonly severity: 'warn' | 'high';
  readonly seatId: string;
  readonly workstation: string;
  readonly clientIds: readonly string[];
  readonly eventCount: number;
  readonly windowStart: string;
  readonly windowEnd: string;
  readonly message: string;
}

/** Persisted client ACL state document. */
export interface ClientAclState {
  readonly schemaVersion: typeof ACL_SCHEMA_VERSION;
  readonly policies: readonly ClientAclPolicy[];
  readonly grants: readonly TemporaryAccessGrant[];
  readonly requests: readonly AccessRequestRecord[];
}

/** Result of evaluating a seat's access to a client file. */
export interface ClientAccessDecision {
  readonly allowed: boolean;
  readonly reason: string;
  readonly tier: ClientAccessTier;
  readonly viaGrantId?: string;
}
