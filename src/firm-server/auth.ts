/**
 * Local password hashing (scrypt with per-user random salt) and SHA-256 hashed session tokens.
 * Zero plaintext passwords or raw session tokens are ever persisted to disk.
 * When a seat has offline TOTP enabled, login also requires a 6-digit authenticator code or a recovery code.
 */
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { fail } from '../core/errors.ts';

const SALT_BYTES = 16;
const KEY_BYTES = 64;
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const MIN_PASSWORD_LEN = 8;
const TOKEN_BYTES = 32;

/** Salted scrypt password digest pair. */
export interface PasswordDigest {
  readonly salt: string;
  readonly hash: string;
}

/** Hashes a password with a fresh 16-byte random salt via scrypt. */
export function hashPassword(password: string): PasswordDigest {
  if (password.length < MIN_PASSWORD_LEN) {
    fail('INVALID_INPUT', `Password must be at least ${MIN_PASSWORD_LEN} characters`);
  }
  const salt = randomBytes(SALT_BYTES).toString('hex');
  const derived = scryptSync(password, salt, KEY_BYTES, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P });
  return { salt, hash: derived.toString('hex') };
}

/** Verifies a candidate password against a stored salt and scrypt hash in constant time. */
export function verifyPassword(password: string, salt: string, expectedHash: string): boolean {
  if (password.length === 0 || salt.length === 0 || expectedHash.length !== KEY_BYTES * 2) {
    return false;
  }
  const expectedBuf = Buffer.from(expectedHash, 'hex');
  const actualBuf = scryptSync(password, salt, KEY_BYTES, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P });
  if (expectedBuf.length !== actualBuf.length) return false;
  return timingSafeEqual(expectedBuf, actualBuf);
}

/** Computes a SHA-256 hex digest of a raw session token. */
export function hashSessionToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

/** Generates a cryptographically random local session token and its SHA-256 storage hash. */
export function generateSessionToken(): { readonly token: string; readonly tokenHash: string } {
  const token = randomBytes(TOKEN_BYTES).toString('hex');
  return { token, tokenHash: hashSessionToken(token) };
}
