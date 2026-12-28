/**
 * Offline TOTP enrollment for firm seats: pending secret, printed recovery codes, and confirm-with-code.
 */
import { fail } from '../core/errors.ts';
import { appendFirmAudit } from './audit.ts';
import { loadFirmServerState, saveFirmServerState } from './persist.ts';
import { consumeRecoveryCode, generateRecoveryCodes } from './recovery.ts';
import { buildOtpauthUri, generateTotpSecret, verifyTotp } from './totp.ts';
import type { FirmSeat, FirmServerState, RecoveryCodeDigest } from './types.ts';

const ISSUER_FALLBACK = 'Sovereign Firm';

/** One-time enrollment payload shown to the seat holder (never persisted in plaintext). */
export interface TotpEnrollmentOffer {
  readonly secretBase32: string;
  readonly otpauthUri: string;
  readonly recoveryCodes: readonly string[];
}

function findSeat(state: FirmServerState, seatId: string): FirmSeat {
  const found = state.seats.find((s) => s.seatId === seatId);
  if (found === undefined) fail('NOT_FOUND', `Unknown seat: ${seatId}`);
  return found;
}

function replaceSeat(state: FirmServerState, seat: FirmSeat): FirmServerState {
  return { ...state, seats: state.seats.map((s) => (s.seatId === seat.seatId ? seat : s)) };
}

function issuerName(state: FirmServerState): string {
  const name = state.firmName.trim();
  return name.length > 0 ? name : ISSUER_FALLBACK;
}

/** Starts offline TOTP enrollment and returns the Base32 key, otpauth URI, and 8 recovery codes. */
export function beginTotpEnrollment(dataDir: string, seatId: string): TotpEnrollmentOffer {
  const state = loadFirmServerState(dataDir);
  if (state.mode !== 'firm-server') fail('NOT_ALLOWED', 'Firm Server mode is not enabled');
  const seat = findSeat(state, seatId);
  if (seat.totpEnabled === true) fail('CONFLICT', '2-step verification is already on for this seat');
  const secretBase32 = generateTotpSecret();
  const issued = generateRecoveryCodes();
  const pending: FirmSeat = {
    ...seat,
    totpPendingSecret: secretBase32,
    recoveryDigests: issued.digests,
  };
  saveFirmServerState(dataDir, replaceSeat(state, pending));
  appendFirmAudit(dataDir, {
    actorSeatId: seat.seatId,
    actorUsername: seat.username,
    action: 'totp.enroll.begin',
    targetType: 'seat',
    targetId: seat.seatId,
  });
  return {
    secretBase32,
    otpauthUri: buildOtpauthUri(secretBase32, seat.username, issuerName(state)),
    recoveryCodes: issued.plaintext,
  };
}

/** Confirms enrollment with a live 6-digit authenticator code and turns TOTP on. */
export function confirmTotpEnrollment(dataDir: string, seatId: string, code: string): void {
  const state = loadFirmServerState(dataDir);
  const seat = findSeat(state, seatId);
  const pending = seat.totpPendingSecret;
  if (pending === undefined || pending.length === 0) {
    fail('INVALID_INPUT', 'Start 2-step verification before confirming a code');
  }
  const checked = verifyTotp({
    secretBase32: pending,
    code,
    unixSeconds: Math.floor(Date.now() / 1000),
    lastAcceptedStep: null,
  });
  if (!checked.ok || checked.step === null) fail('NOT_ALLOWED', checked.reason);
  const enabled: FirmSeat = {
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
    totpEnabled: true,
    totpSecret: pending,
    totpLastStep: null,
    recoveryDigests: seat.recoveryDigests,
  };
  saveFirmServerState(dataDir, replaceSeat(state, enabled));
  appendFirmAudit(dataDir, {
    actorSeatId: seat.seatId,
    actorUsername: seat.username,
    action: 'totp.enroll.confirm',
    targetType: 'seat',
    targetId: seat.seatId,
  });
}

/** Optional authenticator or recovery code presented at login. */
export interface LoginSecondFactor {
  readonly totpCode?: string;
  readonly recoveryCode?: string;
}

/** Result of applying TOTP or a recovery code to a seat at login. */
export interface SecondFactorDecision {
  readonly ok: boolean;
  readonly reason: string;
  readonly seat: FirmSeat;
}

function unusedDigests(seat: FirmSeat): readonly RecoveryCodeDigest[] {
  return seat.recoveryDigests ?? [];
}

function tryTotpLogin(seat: FirmSeat, totpCode: string, unixSeconds: number): SecondFactorDecision | null {
  const secret = seat.totpSecret;
  if (secret === undefined || secret.length === 0) {
    return { ok: false, reason: '2-step verification is misconfigured for this seat', seat };
  }
  const checked = verifyTotp({
    secretBase32: secret,
    code: totpCode,
    unixSeconds,
    lastAcceptedStep: seat.totpLastStep ?? null,
  });
  if (!checked.ok || checked.step === null) return null;
  return { ok: true, reason: 'ok', seat: { ...seat, totpLastStep: checked.step } };
}

function tryRecoveryLogin(seat: FirmSeat, recoveryCode: string): SecondFactorDecision | null {
  const consumed = consumeRecoveryCode(unusedDigests(seat), recoveryCode);
  if (!consumed.ok) return null;
  return { ok: true, reason: 'ok', seat: { ...seat, recoveryDigests: consumed.next } };
}

function firstHit(primary: SecondFactorDecision | null, secondary: SecondFactorDecision | null): SecondFactorDecision | null {
  if (primary !== null) return primary;
  return secondary;
}

function decideEnabledFactor(
  seat: FirmSeat,
  totpCode: string,
  recoveryCode: string,
  unixSeconds: number,
): SecondFactorDecision {
  if (totpCode.length === 0 && recoveryCode.length === 0) {
    return { ok: false, reason: 'Enter a 6-digit authenticator code or an unused recovery code', seat };
  }
  const totpHit = totpCode.length > 0 ? tryTotpLogin(seat, totpCode, unixSeconds) : null;
  const recoveryHit = recoveryCode.length > 0 ? tryRecoveryLogin(seat, recoveryCode) : null;
  const hit = firstHit(totpHit, recoveryHit);
  if (hit !== null) return hit;
  return { ok: false, reason: 'Invalid authenticator or recovery code', seat };
}

/** Applies TOTP or a one-time recovery code when the seat has 2-step verification enabled. */
export function applyLoginSecondFactor(
  seat: FirmSeat,
  factor: LoginSecondFactor,
  unixSeconds: number,
): SecondFactorDecision {
  if (seat.totpEnabled !== true) return { ok: true, reason: 'ok', seat };
  return decideEnabledFactor(seat, (factor.totpCode ?? '').trim(), (factor.recoveryCode ?? '').trim(), unixSeconds);
}
