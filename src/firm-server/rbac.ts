/**
 * Per-seat / per-client / per-module RBAC and segregation-of-duties enforcement.
 * Uses ReadonlyMap / ReadonlySet lookups (FM-026) and fail-closed checks.
 */
import { fail } from '../core/errors.ts';
import type { ModuleId } from '../modules/types.ts';
import type { FirmPermission, FirmRole, FirmSeat } from './types.ts';

const ALL_PERMS: readonly FirmPermission[] = [
  'books:read',
  'books:write',
  'entries:approve',
  'period:lock',
  'return:prepare',
  'return:approve',
  'users:manage',
  'audit:read',
  'exports:run',
  'ingestion:run',
];

const ROLE_PERMISSION_MAP: ReadonlyMap<FirmRole, ReadonlySet<FirmPermission>> = new Map([
  ['partner', new Set<FirmPermission>(ALL_PERMS)],
  [
    'manager',
    new Set<FirmPermission>([
      'books:read',
      'books:write',
      'entries:approve',
      'period:lock',
      'return:prepare',
      'return:approve',
      'audit:read',
      'exports:run',
      'ingestion:run',
    ]),
  ],
  [
    'reviewer',
    new Set<FirmPermission>([
      'books:read',
      'entries:approve',
      'period:lock',
      'return:approve',
      'audit:read',
      'exports:run',
    ]),
  ],
  [
    'preparer',
    new Set<FirmPermission>(['books:read', 'books:write', 'return:prepare', 'exports:run', 'ingestion:run']),
  ],
  ['bookkeeper', new Set<FirmPermission>(['books:read', 'books:write', 'ingestion:run'])],
  ['read-only', new Set<FirmPermission>(['books:read'])],
]);

/** Returns true if the given string is a recognized FirmRole. */
export function isFirmRole(value: string): value is FirmRole {
  return ROLE_PERMISSION_MAP.has(value as FirmRole);
}

/** Returns the set of permissions granted to a given firm role. */
export function getRolePermissions(role: FirmRole): ReadonlySet<FirmPermission> {
  return ROLE_PERMISSION_MAP.get(role) ?? new Set<FirmPermission>();
}

/** Access check request for a firm seat. */
export interface SeatAccessCheck {
  readonly permission: FirmPermission;
  readonly clientId?: string;
  readonly moduleId?: ModuleId;
}

/** Result of evaluating a seat's RBAC access. */
export interface SeatAccessDecision {
  readonly allowed: boolean;
  readonly reason: string;
}

function isAllowedInScope(allowed: readonly string[] | '*', target: string | undefined): boolean {
  if (target === undefined || allowed === '*') return true;
  return allowed.includes(target);
}

/** Evaluates whether a seat has the requested permission, client scope, and module scope. */
export function canSeatAccess(seat: FirmSeat, check: SeatAccessCheck): SeatAccessDecision {
  if (!seat.active) return { allowed: false, reason: 'Seat is deactivated' };
  if (!getRolePermissions(seat.role).has(check.permission)) {
    return { allowed: false, reason: `Role ${seat.role} lacks permission ${check.permission}` };
  }
  if (!isAllowedInScope(seat.allowedClientIds, check.clientId)) {
    return { allowed: false, reason: `Seat is not assigned to client ${check.clientId ?? ''}` };
  }
  if (!isAllowedInScope(seat.allowedModules, check.moduleId)) {
    return { allowed: false, reason: `Seat is not permitted to use module ${check.moduleId ?? ''}` };
  }
  return { allowed: true, reason: 'ok' };
}

/**
 * Enforces segregation of duties: the preparer of a locked period close or tax return
 * cannot be the same seat that approves it.
 */
export function assertSegregationOfDuties(
  preparerSeatId: string,
  approverSeatId: string,
  actionLabel: string,
): void {
  if (preparerSeatId.trim() === approverSeatId.trim()) {
    fail(
      'NOT_ALLOWED',
      `Segregation of duties violation on ${actionLabel}: preparer (${preparerSeatId}) cannot approve their own work`,
    );
  }
}
