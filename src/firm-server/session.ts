/**
 * Local Firm Server session issue, verify, and logout with optional offline TOTP or recovery codes.
 */
import { fail } from '../core/errors.ts';
import { appendFirmAudit } from './audit.ts';
import { generateSessionToken, hashSessionToken, verifyPassword } from './auth.ts';
import { applyLoginSecondFactor, type LoginSecondFactor } from './mfa.ts';
import { loadFirmServerState, saveFirmServerState } from './persist.ts';
import { toPublicSeat } from './persist.ts';
import type { FirmSeat, FirmSessionRecord, PublicFirmSeat } from './types.ts';

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const MS_PER_SEC = 1000;

/** Builds a hashed session record for a seat with the standard 12-hour TTL. */
export function buildSessionRecord(seat: FirmSeat, tokenHash: string, nowIso: string): FirmSessionRecord {
  return {
    tokenHash,
    seatId: seat.seatId,
    username: seat.username,
    displayName: seat.displayName,
    role: seat.role,
    createdAt: nowIso,
    expiresAt: new Date(Date.parse(nowIso) + SESSION_TTL_MS).toISOString(),
  };
}

function passwordOk(seat: FirmSeat | undefined, password: string): seat is FirmSeat {
  if (seat === undefined || !seat.active) return false;
  return verifyPassword(password, seat.passwordSalt, seat.passwordHash);
}

function replaceSeat(seats: readonly FirmSeat[], seat: FirmSeat): readonly FirmSeat[] {
  return seats.map((s) => (s.seatId === seat.seatId ? seat : s));
}

/** Authenticates a firm seat with username + password and, when enabled, TOTP or a recovery code. */
export function loginFirmSeat(
  dataDir: string,
  username: string,
  password: string,
  factor: LoginSecondFactor = {},
): { readonly token: string; readonly seat: PublicFirmSeat; readonly expiresAt: string } {
  const state = loadFirmServerState(dataDir);
  if (state.mode !== 'firm-server') fail('NOT_ALLOWED', 'Firm Server mode is not enabled');
  const seat = state.seats.find((s) => s.username === username.trim().toLowerCase());
  if (!passwordOk(seat, password)) fail('NOT_ALLOWED', 'Invalid username or password');
  const now = Date.now();
  const secondFactor = applyLoginSecondFactor(seat, factor, Math.floor(now / MS_PER_SEC));
  if (!secondFactor.ok) fail('NOT_ALLOWED', secondFactor.reason);
  const issued = generateSessionToken();
  const expiresAt = new Date(now + SESSION_TTL_MS).toISOString();
  const rec = buildSessionRecord(secondFactor.seat, issued.tokenHash, new Date(now).toISOString());
  const liveSessions = state.sessions.filter((s) => Date.parse(s.expiresAt) > now);
  saveFirmServerState(dataDir, {
    ...state,
    seats: replaceSeat(state.seats, secondFactor.seat),
    sessions: [...liveSessions, rec],
  });
  appendFirmAudit(dataDir, {
    actorSeatId: secondFactor.seat.seatId,
    actorUsername: secondFactor.seat.username,
    action: 'auth.login',
    targetType: 'seat',
    targetId: secondFactor.seat.seatId,
  });
  return { token: issued.token, seat: toPublicSeat(secondFactor.seat), expiresAt };
}

/** Verifies a raw session token and returns the active seat, or null if invalid/expired. */
export function verifyFirmSession(dataDir: string, rawToken: string): FirmSeat | null {
  if (rawToken.trim().length === 0) return null;
  const state = loadFirmServerState(dataDir);
  const digest = hashSessionToken(rawToken.trim());
  const rec = state.sessions.find((s) => s.tokenHash === digest);
  if (rec === undefined || Date.parse(rec.expiresAt) <= Date.now()) return null;
  const seat = state.seats.find((s) => s.seatId === rec.seatId && s.active);
  return seat ?? null;
}

/** Revokes an active session token. */
export function logoutFirmSession(dataDir: string, rawToken: string): boolean {
  const state = loadFirmServerState(dataDir);
  const digest = hashSessionToken(rawToken.trim());
  const nextSessions = state.sessions.filter((s) => s.tokenHash !== digest);
  if (nextSessions.length === state.sessions.length) return false;
  saveFirmServerState(dataDir, { ...state, sessions: nextSessions });
  return true;
}
