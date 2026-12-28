/**
 * Offline RFC 6238 TOTP (HMAC-SHA-1, 6 digits, 30-second step) using only node:crypto.
 * Secrets are 160-bit Base32 values suitable for Google Authenticator, Authy, 1Password, and Bitwarden.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { fail } from '../core/errors.ts';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const SECRET_BYTES = 20;
const TOTP_DIGITS = 6;
const TOTP_PERIOD_SEC = 30;
const DEFAULT_WINDOW = 1;
const HOTP_MODULUS = 1_000_000;
const BYTE_MASK = 0xff;
const HIGH_BIT_MASK = 0x7f;
const OFFSET_MASK = 0x0f;
const BASE32_BITS = 5;
const BYTE_BITS = 8;
const BASE32_MASK = 31;
const COUNTER_BYTES = 8;
const SHA1_BYTES = 20;

/** Successful or rejected TOTP verification, including the matched time-step for replay defense. */
export interface TotpVerifyResult {
  readonly ok: boolean;
  readonly step: number | null;
  readonly reason: string;
}

/** Inputs for RFC 6238 verification with optional clock-skew window and last-used step. */
export interface TotpVerifyInput {
  readonly secretBase32: string;
  readonly code: string;
  readonly unixSeconds: number;
  readonly window?: number;
  readonly lastAcceptedStep?: number | null;
}

/** Encodes raw bytes as unpadded RFC 4648 Base32 for authenticator enrollment. */
export function encodeBase32(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of bytes) {
    value = (value << BYTE_BITS) | byte;
    bits += BYTE_BITS;
    while (bits >= BASE32_BITS) {
      output += base32Char((value >>> (bits - BASE32_BITS)) & BASE32_MASK);
      bits -= BASE32_BITS;
    }
  }
  if (bits > 0) output += base32Char((value << (BASE32_BITS - bits)) & BASE32_MASK);
  return output;
}

function base32Char(index: number): string {
  const char = BASE32_ALPHABET[index];
  if (char === undefined) fail('INVALID_INPUT', 'Base32 alphabet lookup failed');
  return char;
}

function decodeBase32Char(char: string): number {
  const idx = BASE32_ALPHABET.indexOf(char);
  if (idx < 0) fail('INVALID_INPUT', 'TOTP secret is not valid Base32');
  return idx;
}

/** Decodes a Base32 TOTP secret, ignoring spaces, padding, and letter case. */
export function decodeBase32(secret: string): Buffer {
  const cleaned = secret.replace(/[\s=-]/g, '').toUpperCase();
  if (cleaned.length === 0) fail('INVALID_INPUT', 'TOTP secret is empty');
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  for (const char of cleaned) {
    value = (value << BASE32_BITS) | decodeBase32Char(char);
    bits += BASE32_BITS;
    if (bits >= BYTE_BITS) {
      bytes.push((value >>> (bits - BYTE_BITS)) & BYTE_MASK);
      bits -= BYTE_BITS;
    }
  }
  return Buffer.from(bytes);
}

/** Generates a 160-bit random TOTP secret encoded as Base32. */
export function generateTotpSecret(): string {
  return encodeBase32(randomBytes(SECRET_BYTES));
}

/** Builds an otpauth://totp URI for offline authenticator-app enrollment. */
export function buildOtpauthUri(secretBase32: string, accountName: string, issuer: string): string {
  const label = encodeURIComponent(`${issuer}:${accountName}`);
  const params = new URLSearchParams({
    secret: secretBase32,
    issuer,
    algorithm: 'SHA1',
    digits: String(TOTP_DIGITS),
    period: String(TOTP_PERIOD_SEC),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

function hmacByte(digest: Buffer, index: number): number {
  const value = digest[index];
  if (value === undefined) fail('INVALID_INPUT', 'HOTP digest is truncated');
  return value;
}

function hotpSha1(secret: Buffer, counter: number): string {
  const buf = Buffer.alloc(COUNTER_BYTES);
  buf.writeUInt32BE(Math.floor(counter / 0x1_0000_0000), 0);
  buf.writeUInt32BE(counter >>> 0, 4);
  const digest = createHmac('sha1', secret).update(buf).digest();
  if (digest.length < SHA1_BYTES) fail('INVALID_INPUT', 'HOTP digest is truncated');
  const offset = hmacByte(digest, digest.length - 1) & OFFSET_MASK;
  const bin =
    ((hmacByte(digest, offset) & HIGH_BIT_MASK) << 24) |
    ((hmacByte(digest, offset + 1) & BYTE_MASK) << 16) |
    ((hmacByte(digest, offset + 2) & BYTE_MASK) << 8) |
    (hmacByte(digest, offset + 3) & BYTE_MASK);
  return String(bin % HOTP_MODULUS).padStart(TOTP_DIGITS, '0');
}

/** Returns the RFC 6238 6-digit SHA-1 TOTP for a Unix timestamp. */
export function totpAt(secretBase32: string, unixSeconds: number): string {
  const counter = Math.floor(unixSeconds / TOTP_PERIOD_SEC);
  return hotpSha1(decodeBase32(secretBase32), counter);
}

function normalizeTotpCode(code: string): string | null {
  const trimmed = code.trim();
  if (!/^\d{6}$/.test(trimmed)) return null;
  return trimmed;
}

function codesEqual(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function isReplayedStep(step: number, lastAcceptedStep: number | null | undefined): boolean {
  return lastAcceptedStep !== undefined && lastAcceptedStep !== null && step <= lastAcceptedStep;
}

function matchWindow(input: TotpVerifyInput, code: string, window: number): TotpVerifyResult {
  const current = Math.floor(input.unixSeconds / TOTP_PERIOD_SEC);
  const secret = decodeBase32(input.secretBase32);
  for (let delta = -window; delta <= window; delta += 1) {
    const step = current + delta;
    if (step < 0 || isReplayedStep(step, input.lastAcceptedStep)) continue;
    if (codesEqual(hotpSha1(secret, step), code)) {
      return { ok: true, step, reason: 'ok' };
    }
  }
  return { ok: false, step: null, reason: 'Invalid authenticator code' };
}

/** Verifies a 6-digit TOTP with ±window skew and rejects reuse of an already-accepted time-step. */
export function verifyTotp(input: TotpVerifyInput): TotpVerifyResult {
  const code = normalizeTotpCode(input.code);
  if (code === null) return { ok: false, step: null, reason: 'Authenticator code must be 6 digits' };
  const window = input.window ?? DEFAULT_WINDOW;
  if (window < 0) return { ok: false, step: null, reason: 'TOTP window must be zero or positive' };
  return matchWindow(input, code, window);
}
