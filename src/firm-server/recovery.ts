/**
 * One-time printed recovery codes and Partner local seat reset.
 * Recovery codes are stored only as salted SHA-256 hashes and burned after a single use.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { fail } from '../core/errors.ts';
import { appendFirmAudit } from './audit.ts';
import { hashPassword } from './auth.ts';
import { loadFirmServerState, saveFirmServerState, toPublicSeat } from './persist.ts';
import { canSeatAccess } from './rbac.ts';
import type { FirmSeat, FirmServerState, PublicFirmSeat, RecoveryCodeDigest } from './types.ts';

const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const RECOVERY_CODE_COUNT = 8;
const RECOVERY_GROUP_LEN = 4;
const RECOVERY_SALT_BYTES = 16;
const TEMP_PASSWORD_BYTES = 9;

/** Fresh recovery codes plus the salted hashes that are safe to persist. */
export interface IssuedRecoveryCodes {
  readonly plaintext: readonly string[];
  readonly digests: readonly RecoveryCodeDigest[];
}

function randomAlphabetChar(): string {
  const idx = randomBytes(1)[0];
  if (idx === undefined) fail('INVALID_INPUT', 'Unable to generate recovery code entropy');
  const char = RECOVERY_ALPHABET[idx % RECOVERY_ALPHABET.length];
  if (char === undefined) fail('INVALID_INPUT', 'Recovery alphabet lookup failed');
  return char;
}

function randomRecoveryGroup(): string {
  let group = '';
  for (let i = 0; i < RECOVERY_GROUP_LEN; i += 1) group += randomAlphabetChar();
  return group;
}

/** Normalizes a recovery code by stripping spaces/dashes and uppercasing. */
export function normalizeRecoveryCode(code: string): string {
  return code.replace(/[\s-]/g, '').toUpperCase();
}

function hashNormalizedCode(normalized: string, salt: string): string {
  return createHash('sha256').update(`${salt}:${normalized}`, 'utf8').digest('hex');
}

/** Hashes one recovery code with a fresh random salt (SHA-256). */
export function hashRecoveryCode(code: string): RecoveryCodeDigest {
  const normalized = normalizeRecoveryCode(code);
  if (normalized.length !== RECOVERY_GROUP_LEN * 2) {
    fail('INVALID_INPUT', 'Recovery code must be 8 letters or digits');
  }
  const salt = randomBytes(RECOVERY_SALT_BYTES).toString('hex');
  return { salt, hash: hashNormalizedCode(normalized, salt), used: false };
}

function digestMatches(code: string, digest: RecoveryCodeDigest): boolean {
  if (digest.used) return false;
  const actual = Buffer.from(hashNormalizedCode(normalizeRecoveryCode(code), digest.salt), 'hex');
  const expected = Buffer.from(digest.hash, 'hex');
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

/** Generates 8 human-readable single-use recovery codes and their salted hashes. */
export function generateRecoveryCodes(): IssuedRecoveryCodes {
  const plaintext: string[] = [];
  const seen = new Set<string>();
  while (plaintext.length < RECOVERY_CODE_COUNT) {
    const code = `${randomRecoveryGroup()}-${randomRecoveryGroup()}`;
    if (seen.has(code)) continue;
    seen.add(code);
    plaintext.push(code);
  }
  return { plaintext, digests: plaintext.map((code) => hashRecoveryCode(code)) };
}

/** Result of attempting to consume a recovery code against stored digests. */
export interface ConsumeRecoveryResult {
  readonly ok: boolean;
  readonly next: readonly RecoveryCodeDigest[];
}

/** Burns the matching unused recovery code; reused or unknown codes fail closed. */
export function consumeRecoveryCode(
  digests: readonly RecoveryCodeDigest[],
  code: string,
): ConsumeRecoveryResult {
  const idx = digests.findIndex((digest) => digestMatches(code, digest));
  if (idx < 0) return { ok: false, next: digests };
  const next = digests.map((digest, i) => (i === idx ? { ...digest, used: true } : digest));
  return { ok: true, next };
}

function findSeat(state: FirmServerState, seatId: string): FirmSeat {
  const found = state.seats.find((s) => s.seatId === seatId);
  if (found === undefined) fail('NOT_FOUND', `Unknown seat: ${seatId}`);
  return found;
}

function findSeatByUsername(state: FirmServerState, username: string): FirmSeat {
  const norm = username.trim().toLowerCase();
  const found = state.seats.find((s) => s.username === norm);
  if (found === undefined) fail('NOT_FOUND', `Unknown username: ${norm}`);
  return found;
}

function generateTempPassword(): string {
  return `Tmp-${randomBytes(TEMP_PASSWORD_BYTES).toString('base64url')}`;
}

function clearedMfaSeat(seat: FirmSeat): FirmSeat {
  return {
    seatId: seat.seatId,
    username: seat.username,
    displayName: seat.displayName,
    role: seat.role,
    passwordSalt: seat.passwordSalt,
    passwordHash: seat.passwordHash,
    allowedClientIds: seat.allowedClientIds,
    allowedModules: seat.allowedModules,
    active: seat.active,
    createdAt: seat.createdAt,
    totpEnabled: false,
    totpLastStep: null,
    recoveryDigests: [],
  };
}

/** Input for a Partner local reset of a staff seat password and/or TOTP 2FA. */
export interface PartnerResetInput {
  readonly actorSeatId: string;
  readonly targetUsername: string;
  readonly resetTotp: boolean;
  readonly resetPassword: boolean;
}

/** Result of a Partner local reset, including a one-time temporary password when issued. */
export interface PartnerResetResult {
  readonly seat: PublicFirmSeat;
  readonly temporaryPassword: string | null;
}

function applyPasswordReset(seat: FirmSeat, resetPassword: boolean): { seat: FirmSeat; temporaryPassword: string | null } {
  if (!resetPassword) return { seat, temporaryPassword: null };
  const temporaryPassword = generateTempPassword();
  const digest = hashPassword(temporaryPassword);
  return { seat: { ...seat, passwordSalt: digest.salt, passwordHash: digest.hash }, temporaryPassword };
}

function yesNo(flag: boolean): string {
  return flag ? 'yes' : 'no';
}

function requirePartnerReset(state: FirmServerState, input: PartnerResetInput): { actor: FirmSeat; target: FirmSeat } {
  if (!input.resetTotp && !input.resetPassword) {
    fail('INVALID_INPUT', 'Choose password reset, 2FA reset, or both');
  }
  if (state.mode !== 'firm-server') fail('NOT_ALLOWED', 'Firm Server mode is not enabled');
  const actor = findSeat(state, input.actorSeatId);
  const access = canSeatAccess(actor, { permission: 'users:manage' });
  if (!access.allowed) fail('NOT_ALLOWED', access.reason);
  return { actor, target: findSeatByUsername(state, input.targetUsername) };
}

/** Partner/admin local reset of a locked-out staff seat, recorded on the immutable audit log. */
export function partnerResetSeat(dataDir: string, input: PartnerResetInput): PartnerResetResult {
  const state = loadFirmServerState(dataDir);
  const { actor, target } = requirePartnerReset(state, input);
  const afterMfa = input.resetTotp ? clearedMfaSeat(target) : target;
  const afterPass = applyPasswordReset(afterMfa, input.resetPassword);
  const nextSeats = state.seats.map((s) => (s.seatId === target.seatId ? afterPass.seat : s));
  const nextSessions = state.sessions.filter((s) => s.seatId !== target.seatId);
  saveFirmServerState(dataDir, { ...state, seats: nextSeats, sessions: nextSessions });
  appendFirmAudit(dataDir, {
    actorSeatId: actor.seatId,
    actorUsername: actor.username,
    action: 'seat.partner-reset',
    targetType: 'seat',
    targetId: target.seatId,
    details: {
      username: target.username,
      resetTotp: yesNo(input.resetTotp),
      resetPassword: yesNo(input.resetPassword),
    },
  });
  return { seat: toPublicSeat(afterPass.seat), temporaryPassword: afterPass.temporaryPassword };
}
