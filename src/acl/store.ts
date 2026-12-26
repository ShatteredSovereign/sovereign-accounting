/**
 * Atomic JSON store for Client ACL policies, 1-click Staff Access Requests,
 * and Temporary Access Grants (FM-006, FM-011, FM-031).
 */
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { fail } from '../core/errors.ts';
import { readJsonFileOrNull, writeJsonAtomic } from '../modules/fs-atomic.ts';
import { appendClientAccessAudit } from './audit.ts';
import { computeGrantExpiry, isAccessGrantScope, isClientAccessTier } from './policy.ts';
import {
  ACL_SCHEMA_VERSION,
  type AccessGrantScope,
  type AccessRequestRecord,
  type ClientAclPolicy,
  type ClientAclState,
  type ClientAccessTier,
  type TemporaryAccessGrant,
} from './types.ts';

const ACL_FILE = 'client-acls.json';

function aclFilePath(dataDir: string): string {
  return join(dataDir, ACL_FILE);
}

/** Creates an empty client ACL state document. */
export function createEmptyClientAclState(): ClientAclState {
  return {
    schemaVersion: ACL_SCHEMA_VERSION,
    policies: [],
    grants: [],
    requests: [],
  };
}

/** Loads persisted Client ACL state, or returns an empty state if absent. */
export function loadClientAclState(dataDir: string): ClientAclState {
  const raw = readJsonFileOrNull(aclFilePath(dataDir));
  if (raw === null) return createEmptyClientAclState();
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    fail('INVALID_INPUT', 'Corrupt client-acls.json: expected object');
  }
  const obj = raw as Partial<ClientAclState>;
  if (obj.schemaVersion !== ACL_SCHEMA_VERSION) {
    fail('INVALID_INPUT', 'Unsupported client-acls.json schema version');
  }
  return {
    schemaVersion: ACL_SCHEMA_VERSION,
    policies: Array.isArray(obj.policies) ? obj.policies : [],
    grants: Array.isArray(obj.grants) ? obj.grants : [],
    requests: Array.isArray(obj.requests) ? obj.requests : [],
  };
}

/** Persists Client ACL state atomically. */
export function saveClientAclState(dataDir: string, state: ClientAclState): void {
  writeJsonAtomic(aclFilePath(dataDir), state);
}

/** Input for setting or updating a client's ACL tier and assigned team. */
export interface SetClientAclInput {
  readonly clientId: string;
  readonly tier: ClientAccessTier;
  readonly signingPartnerSeatId?: string;
  readonly assignedSeatIds?: readonly string[];
  readonly actorSeatId: string;
  readonly workstation?: string;
}

/** Sets or updates a client's ACL policy and logs the change to the audit trail. */
export function setClientAclPolicy(dataDir: string, input: SetClientAclInput): ClientAclState {
  const clientId = input.clientId.trim();
  if (clientId.length === 0) fail('INVALID_INPUT', 'clientId is required');
  if (!isClientAccessTier(input.tier)) fail('INVALID_INPUT', `Invalid client access tier: ${String(input.tier)}`);

  const state = loadClientAclState(dataDir);
  const nowIso = new Date().toISOString();
  const policy: ClientAclPolicy = {
    clientId,
    tier: input.tier,
    ...(input.signingPartnerSeatId ? { signingPartnerSeatId: input.signingPartnerSeatId } : {}),
    assignedSeatIds: [...new Set(input.assignedSeatIds ?? [])],
    updatedAt: nowIso,
    updatedBySeatId: input.actorSeatId,
  };
  const next: ClientAclState = {
    ...state,
    policies: [...state.policies.filter((p) => p.clientId !== clientId), policy],
  };
  saveClientAclState(dataDir, next);
  appendClientAccessAudit(dataDir, {
    seatId: input.actorSeatId,
    clientId,
    action: 'edit',
    detail: `Set ACL tier=${input.tier} assigned=[${policy.assignedSeatIds.join(',')}]`,
    ...(input.workstation === undefined ? {} : { workstation: input.workstation }),
  });
  return next;
}

/** Input for creating a 1-click staff access request. */
export interface CreateAccessRequestInput {
  readonly seatId: string;
  readonly seatName: string;
  readonly clientId: string;
  readonly reason: string;
  readonly workstation?: string;
}

/** Submits a 1-click staff access request for a restricted client. */
export function createAccessRequest(
  dataDir: string,
  input: CreateAccessRequestInput,
): { readonly state: ClientAclState; readonly request: AccessRequestRecord } {
  const clientId = input.clientId.trim();
  const seatId = input.seatId.trim();
  const reason = input.reason.trim();
  if (clientId.length === 0 || seatId.length === 0 || reason.length === 0) {
    fail('INVALID_INPUT', 'seatId, clientId, and reason are required');
  }
  const state = loadClientAclState(dataDir);
  const request: AccessRequestRecord = {
    requestId: `req-${randomUUID().slice(0, 8)}`,
    seatId,
    seatName: input.seatName.trim() || seatId,
    clientId,
    reason,
    status: 'pending',
    requestedAt: new Date().toISOString(),
    decidedAt: null,
    decidedBySeatId: null,
    grantedScope: null,
  };
  const next: ClientAclState = { ...state, requests: [...state.requests, request] };
  saveClientAclState(dataDir, next);
  return { state: next, request };
}

/** Input for approving or denying a pending access request. */
export interface DecideAccessRequestInput {
  readonly requestId: string;
  readonly decision: 'approve' | 'deny';
  readonly scope?: AccessGrantScope;
  readonly actorSeatId: string;
  readonly actorRole: string;
  readonly workstation?: string;
}

function buildApprovedGrant(
  target: AccessRequestRecord,
  scope: AccessGrantScope,
  actorSeatId: string,
  nowIso: string,
): TemporaryAccessGrant {
  return {
    grantId: `grant-${randomUUID().slice(0, 8)}`,
    seatId: target.seatId,
    clientId: target.clientId,
    scope,
    grantedBySeatId: actorSeatId,
    grantedAt: nowIso,
    expiresAt: computeGrantExpiry(scope, nowIso),
    reason: target.reason,
    active: true,
  };
}

/** Approves (issuing a scoped grant) or denies a pending access request. */
export function decideAccessRequest(
  dataDir: string,
  input: DecideAccessRequestInput,
): { readonly state: ClientAclState; readonly request: AccessRequestRecord; readonly grant?: TemporaryAccessGrant } {
  if (input.actorRole !== 'partner') {
    fail('NOT_ALLOWED', 'Only a partner/owner seat may approve or deny client access requests');
  }
  const state = loadClientAclState(dataDir);
  const target = state.requests.find((r) => r.requestId === input.requestId);
  if (!target) fail('NOT_FOUND', `Access request not found: ${input.requestId}`);
  if (target.status !== 'pending') fail('INVALID_INPUT', `Access request already decided: ${target.status}`);

  const nowIso = new Date().toISOString();
  const scope: AccessGrantScope | null = input.decision === 'approve' ? (input.scope ?? 'session') : null;
  if (scope !== null && !isAccessGrantScope(scope)) fail('INVALID_INPUT', `Invalid grant scope: ${String(scope)}`);

  const updatedReq: AccessRequestRecord = {
    ...target,
    status: input.decision === 'approve' ? 'approved' : 'denied',
    decidedAt: nowIso,
    decidedBySeatId: input.actorSeatId,
    grantedScope: scope,
  };
  const createdGrant = scope !== null ? buildApprovedGrant(target, scope, input.actorSeatId, nowIso) : undefined;
  const next: ClientAclState = {
    ...state,
    requests: state.requests.map((r) => (r.requestId === target.requestId ? updatedReq : r)),
    grants: createdGrant ? [...state.grants, createdGrant] : state.grants,
  };
  saveClientAclState(dataDir, next);
  appendClientAccessAudit(dataDir, {
    seatId: input.actorSeatId,
    clientId: target.clientId,
    action: input.decision === 'approve' ? 'grant' : 'denied',
    detail: `Request ${target.requestId} for seat ${target.seatId}: ${input.decision}${scope ? ` (${scope})` : ''}`,
    ...(input.workstation === undefined ? {} : { workstation: input.workstation }),
  });
  return { state: next, request: updatedReq, ...(createdGrant === undefined ? {} : { grant: createdGrant }) };
}

/** Input for revoking an active temporary access grant. */
export interface RevokeAccessGrantInput {
  readonly grantId: string;
  readonly actorSeatId: string;
  readonly actorRole: string;
  readonly workstation?: string;
}

/** Revokes an active temporary access grant and logs the revocation. */
export function revokeAccessGrant(dataDir: string, input: RevokeAccessGrantInput): ClientAclState {
  if (input.actorRole !== 'partner') {
    fail('NOT_ALLOWED', 'Only a partner/owner seat may revoke client access grants');
  }
  const state = loadClientAclState(dataDir);
  const existing = state.grants.find((g) => g.grantId === input.grantId);
  if (!existing) fail('NOT_FOUND', `Grant not found: ${input.grantId}`);
  const next: ClientAclState = {
    ...state,
    grants: state.grants.map((g) => (g.grantId === input.grantId ? { ...g, active: false } : g)),
  };
  saveClientAclState(dataDir, next);
  appendClientAccessAudit(dataDir, {
    seatId: input.actorSeatId,
    clientId: existing.clientId,
    action: 'revoke',
    detail: `Revoked grant ${input.grantId} for seat ${existing.seatId}`,
    ...(input.workstation === undefined ? {} : { workstation: input.workstation }),
  });
  return next;
}
