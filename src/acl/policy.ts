/**
 * Pure fail-closed Client-Level ACL evaluator and grant expiry calculator (FM-026, FM-029).
 */
import type { FirmSeat } from '../firm-server/types.ts';
import type {
  AccessGrantScope,
  ClientAccessDecision,
  ClientAccessTier,
  ClientAclPolicy,
  ClientAclState,
  TemporaryAccessGrant,
} from './types.ts';

const VALID_TIERS: ReadonlySet<string> = new Set<ClientAccessTier>([
  'standard',
  'assigned_only',
  'partner_only',
]);

const VALID_SCOPES: ReadonlySet<string> = new Set<AccessGrantScope>([
  'session',
  '24h',
  'client',
  'permanent',
]);

const SESSION_GRANT_MS = 4 * 60 * 60 * 1000;
const DAY_GRANT_MS = 24 * 60 * 60 * 1000;

/** Returns true when value is a valid ClientAccessTier. */
export function isClientAccessTier(value: unknown): value is ClientAccessTier {
  return typeof value === 'string' && VALID_TIERS.has(value);
}

/** Returns true when value is a valid AccessGrantScope. */
export function isAccessGrantScope(value: unknown): value is AccessGrantScope {
  return typeof value === 'string' && VALID_SCOPES.has(value);
}

/** Computes the ISO expiry timestamp for a grant scope (or null if non-expiring). */
export function computeGrantExpiry(scope: AccessGrantScope, nowIso: string): string | null {
  const baseMs = Date.parse(nowIso);
  const safeBase = Number.isFinite(baseMs) ? baseMs : Date.now();
  if (scope === 'session') return new Date(safeBase + SESSION_GRANT_MS).toISOString();
  if (scope === '24h') return new Date(safeBase + DAY_GRANT_MS).toISOString();
  return null;
}

/** Returns the explicit ACL policy for a client, or undefined if default (standard). */
export function findClientPolicy(
  state: ClientAclState,
  clientId: string,
): ClientAclPolicy | undefined {
  return state.policies.find((p) => p.clientId === clientId);
}

function isGrantActiveAt(grant: TemporaryAccessGrant, nowMs: number): boolean {
  if (!grant.active) return false;
  if (grant.expiresAt === null) return true;
  const expMs = Date.parse(grant.expiresAt);
  return Number.isFinite(expMs) && expMs > nowMs;
}

/** Finds an active non-expired temporary grant for (seatId, clientId). */
export function findActiveGrant(
  state: ClientAclState,
  seatId: string,
  clientId: string,
  nowIso: string,
): TemporaryAccessGrant | undefined {
  const parsed = Date.parse(nowIso);
  const nowMs = Number.isFinite(parsed) ? parsed : Date.now();
  return state.grants.find(
    (g) => g.seatId === seatId && g.clientId === clientId && isGrantActiveAt(g, nowMs),
  );
}

function seatAllowsClientScope(seat: FirmSeat, clientId: string): boolean {
  return seat.allowedClientIds === '*' || seat.allowedClientIds.includes(clientId);
}

function isAssignedToPolicy(policy: ClientAclPolicy, seatId: string): boolean {
  if (policy.signingPartnerSeatId === seatId) return true;
  return policy.assignedSeatIds.includes(seatId);
}

/**
 * Evaluates whether a seat may access a client file (fail-closed).
 * - Inactive seats are always denied.
 * - Partners have access to all tiers.
 * - partner_only: partner or active grant only.
 * - assigned_only: partner, signing partner, assigned seat, or active grant.
 * - standard: any active seat permitted by seat.allowedClientIds (or active grant).
 */
function evaluateTierDecision(
  policy: ClientAclPolicy | undefined,
  tier: ClientAccessTier,
  seat: FirmSeat,
  clientId: string,
): ClientAccessDecision {
  if (tier === 'partner_only') {
    return { allowed: false, reason: 'Client is partner-only / VIP restricted', tier };
  }
  if (tier === 'assigned_only') {
    const ok = policy !== undefined && isAssignedToPolicy(policy, seat.seatId);
    return ok
      ? { allowed: true, reason: 'Seat is assigned to client engagement', tier }
      : { allowed: false, reason: 'Client is restricted to assigned team only', tier };
  }
  return seatAllowsClientScope(seat, clientId)
    ? { allowed: true, reason: 'Standard firm access', tier }
    : { allowed: false, reason: 'Seat client scope excludes this client', tier };
}

/** Evaluates whether a seat may access a client file (fail-closed across all ACL tiers). */
export function canSeatViewClient(
  state: ClientAclState,
  seat: FirmSeat,
  clientId: string,
  nowIso: string = new Date().toISOString(),
): ClientAccessDecision {
  const policy = findClientPolicy(state, clientId);
  const tier: ClientAccessTier = policy?.tier ?? 'standard';
  if (!seat.active) return { allowed: false, reason: 'Seat is deactivated', tier };
  if (seat.role === 'partner') return { allowed: true, reason: 'Partner role has full client access', tier };
  const grant = findActiveGrant(state, seat.seatId, clientId, nowIso);
  if (grant !== undefined) {
    return { allowed: true, reason: `Active ${grant.scope} grant`, tier, viaGrantId: grant.grantId };
  }
  return evaluateTierDecision(policy, tier, seat, clientId);
}

/** Filters any client list fail-closed so unauthorized seats receive zero metadata. */
export function filterClientsForSeat<T>(
  state: ClientAclState,
  seat: FirmSeat,
  clients: readonly T[],
  idOf: (item: T) => string,
): readonly T[] {
  const nowIso = new Date().toISOString();
  return clients.filter((c) => canSeatViewClient(state, seat, idOf(c), nowIso).allowed);
}
