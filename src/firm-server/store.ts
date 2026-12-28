/**
 * Self-Hosted Firm Server state store.
 * Personal & Solo Business run with zero login out of the box; 1-click opt-in upgrades to
 * Multi-Seat Business / Accounting Firm mode with local login, RBAC, and segregation of duties.
 */
import { randomUUID } from 'node:crypto';
import { fail } from '../core/errors.ts';
import type { ModuleId } from '../modules/types.ts';
import { appendFirmAudit } from './audit.ts';
import { generateSessionToken, hashPassword } from './auth.ts';
import { loadFirmServerState, saveFirmServerState, toPublicSeat } from './persist.ts';
import { assertSegregationOfDuties, canSeatAccess, isFirmRole } from './rbac.ts';
import { buildSessionRecord } from './session.ts';
import type {
  FirmRole,
  FirmSeat,
  FirmServerState,
  PreparedWorkItem,
  PublicFirmSeat,
} from './types.ts';

export { loadFirmServerState, toPublicSeat } from './persist.ts';
export { loginFirmSeat, logoutFirmSession, verifyFirmSession } from './session.ts';

/** Input for 1-click opt-in upgrade from Personal / Solo Business to Firm Server mode. */
export interface UpgradeFirmServerInput {
  readonly firmName: string;
  readonly adminUsername: string;
  readonly adminDisplayName: string;
  readonly adminPassword: string;
}

/** Upgrades a local workspace into Multi-Seat Firm Server mode with an initial Partner seat. */
export function upgradeToFirmServer(
  dataDir: string,
  input: UpgradeFirmServerInput,
): { readonly state: FirmServerState; readonly adminSeat: PublicFirmSeat; readonly token: string } {
  const existing = loadFirmServerState(dataDir);
  if (existing.mode === 'firm-server') {
    fail('CONFLICT', 'Workspace is already running in Multi-Seat Firm Server mode');
  }
  const username = input.adminUsername.trim().toLowerCase();
  if (username.length === 0) fail('INVALID_INPUT', 'Admin username is required');
  const digest = hashPassword(input.adminPassword);
  const now = new Date().toISOString();
  const seat: FirmSeat = {
    seatId: `seat-${randomUUID().slice(0, 8)}`,
    username,
    displayName: input.adminDisplayName.trim() || username,
    role: 'partner',
    passwordSalt: digest.salt,
    passwordHash: digest.hash,
    allowedClientIds: '*',
    allowedModules: '*',
    active: true,
    createdAt: now,
  };
  const issued = generateSessionToken();
  const sessionRec = buildSessionRecord(seat, issued.tokenHash, now);
  const next: FirmServerState = {
    schemaVersion: '1.0.0',
    mode: 'firm-server',
    authRequired: true,
    firmName: input.firmName.trim() || 'Sovereign Firm',
    upgradedAt: now,
    seats: [seat],
    sessions: [sessionRec],
    workItems: [],
  };
  saveFirmServerState(dataDir, next);
  appendFirmAudit(dataDir, {
    actorSeatId: seat.seatId,
    actorUsername: seat.username,
    action: 'firm-server.upgrade',
    targetType: 'workspace',
    targetId: next.firmName,
    details: { mode: 'firm-server' },
  });
  return { state: next, adminSeat: toPublicSeat(seat), token: issued.token };
}

/** Input for creating a new firm seat. */
export interface AddFirmSeatInput {
  readonly actorSeatId: string;
  readonly username: string;
  readonly displayName: string;
  readonly password: string;
  readonly role: FirmRole;
  readonly allowedClientIds?: readonly string[] | '*';
  readonly allowedModules?: readonly ModuleId[] | '*';
}

function findSeatOrThrow(state: FirmServerState, seatId: string): FirmSeat {
  const found = state.seats.find((s) => s.seatId === seatId);
  if (found === undefined) fail('NOT_FOUND', `Unknown seat: ${seatId}`);
  return found;
}

function normalizeAndValidateNewUsername(state: FirmServerState, input: AddFirmSeatInput): string {
  if (!isFirmRole(input.role)) fail('INVALID_INPUT', `Unknown firm role: ${String(input.role)}`);
  const username = input.username.trim().toLowerCase();
  if (username.length === 0) fail('INVALID_INPUT', 'Username is required');
  if (state.seats.some((s) => s.username === username)) {
    fail('DUPLICATE', `Username already exists: ${username}`);
  }
  return username;
}

/** Adds a new firm seat after verifying the actor holds users:manage permission. */
export function addFirmSeat(dataDir: string, input: AddFirmSeatInput): PublicFirmSeat {
  const state = loadFirmServerState(dataDir);
  if (state.mode !== 'firm-server') fail('NOT_ALLOWED', 'Upgrade to Firm Server mode first');
  const actor = findSeatOrThrow(state, input.actorSeatId);
  const access = canSeatAccess(actor, { permission: 'users:manage' });
  if (!access.allowed) fail('NOT_ALLOWED', access.reason);
  const username = normalizeAndValidateNewUsername(state, input);
  const digest = hashPassword(input.password);
  const seat: FirmSeat = {
    seatId: `seat-${randomUUID().slice(0, 8)}`,
    username,
    displayName: input.displayName.trim() || username,
    role: input.role,
    passwordSalt: digest.salt,
    passwordHash: digest.hash,
    allowedClientIds: input.allowedClientIds ?? '*',
    allowedModules: input.allowedModules ?? '*',
    active: true,
    createdAt: new Date().toISOString(),
  };
  saveFirmServerState(dataDir, { ...state, seats: [...state.seats, seat] });
  appendFirmAudit(dataDir, {
    actorSeatId: actor.seatId,
    actorUsername: actor.username,
    action: 'seat.create',
    targetType: 'seat',
    targetId: seat.seatId,
    details: { username: seat.username, role: seat.role },
  });
  return toPublicSeat(seat);
}

/** Records a prepared close or tax return so a different seat must approve it. */
export function recordPreparedWork(
  dataDir: string,
  input: { readonly workId: string; readonly kind: 'period-lock' | 'tax-return'; readonly clientId: string; readonly preparerSeatId: string },
): PreparedWorkItem {
  const state = loadFirmServerState(dataDir);
  const preparer = findSeatOrThrow(state, input.preparerSeatId);
  const needed = input.kind === 'tax-return' ? 'return:prepare' : 'books:write';
  const access = canSeatAccess(preparer, { permission: needed, clientId: input.clientId });
  if (!access.allowed) fail('NOT_ALLOWED', access.reason);
  const item: PreparedWorkItem = {
    workId: input.workId,
    kind: input.kind,
    clientId: input.clientId,
    preparerSeatId: preparer.seatId,
    preparedAt: new Date().toISOString(),
    approvedBySeatId: null,
    approvedAt: null,
  };
  saveFirmServerState(dataDir, { ...state, workItems: [...state.workItems.filter((w) => w.workId !== item.workId), item] });
  appendFirmAudit(dataDir, {
    actorSeatId: preparer.seatId,
    actorUsername: preparer.username,
    action: `work.prepare.${input.kind}`,
    targetType: input.kind,
    targetId: item.workId,
    details: { clientId: input.clientId },
  });
  return item;
}

/** Approves a prepared close or tax return after enforcing RBAC and segregation of duties. */
export function approvePreparedWork(
  dataDir: string,
  workId: string,
  approverSeatId: string,
): PreparedWorkItem {
  const state = loadFirmServerState(dataDir);
  const item = state.workItems.find((w) => w.workId === workId);
  if (item === undefined) fail('NOT_FOUND', `Unknown work item: ${workId}`);
  const approver = findSeatOrThrow(state, approverSeatId);
  const needed = item.kind === 'tax-return' ? 'return:approve' : 'period:lock';
  const access = canSeatAccess(approver, { permission: needed, clientId: item.clientId });
  if (!access.allowed) fail('NOT_ALLOWED', access.reason);
  assertSegregationOfDuties(item.preparerSeatId, approver.seatId, item.kind);
  const approved: PreparedWorkItem = {
    ...item,
    approvedBySeatId: approver.seatId,
    approvedAt: new Date().toISOString(),
  };
  saveFirmServerState(dataDir, {
    ...state,
    workItems: state.workItems.map((w) => (w.workId === workId ? approved : w)),
  });
  appendFirmAudit(dataDir, {
    actorSeatId: approver.seatId,
    actorUsername: approver.username,
    action: `work.approve.${item.kind}`,
    targetType: item.kind,
    targetId: item.workId,
    details: { preparerSeatId: item.preparerSeatId, clientId: item.clientId },
  });
  return approved;
}
