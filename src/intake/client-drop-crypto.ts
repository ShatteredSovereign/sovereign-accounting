/**
 * Authenticated AES-256-GCM encryption & filename safety helpers for Encrypted Client Document Drop
 * (FM-006, FM-008, FM-010, FM-012, FM-016, FM-029).
 * Uses Node built-in node:crypto exclusively (zero DPAPI, random 96-bit IV + 128-bit auth tag).
 */
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { appendClientAccessAudit, canSeatViewClient, loadClientAclState } from '../acl/index.ts';
import type { FirmSeat } from '../firm-server/types.ts';
import { readBoundedUtf8, writeJsonAtomic } from '../modules/fs-atomic.ts';
import { assertSafeJsonObject } from '../signing/helpers.ts';
import {
  CLIENT_DROP_TOKENS_SCHEMA,
  type ClientDropTokenRecord,
  type ClientDropTokenStore,
  type ClientDropVaultRecord,
  type ClientDropVaultStore,
  type EncryptedDropPayload,
} from './client-drop-types.ts';
export type { EncryptedDropPayload };
import { dirname, join } from 'node:path';
import { readRegularFileSync, writeAtomicFile } from '../backup/fs-safe.ts';
import { fail } from '../core/errors.ts';
import { sha256, toHex } from '../core/hash.ts';

/** Schema version for AES-256-GCM encrypted client drop payloads. */
export const CLIENT_DROP_VAULT_SCHEMA = 'sovereign.client-drop-vault.v1' as const;

const KEY_FILE = 'client-drop.key';
const KEY_BYTES = 32;
const GCM_IV_BYTES = 12;
const GCM_TAG_BYTES = 16;

const WINDOWS_RESERVED_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:.|$)/i;

/** Computes lowercase hex SHA-256 digest of a raw drop token (raw tokens are never stored). */
export function hashDropToken(rawToken: string): string {
  return toHex(sha256(rawToken));
}

/** Constant-time comparison of two hex SHA-256 hashes. */
export function equalTokenHash(aHex: string, bHex: string): boolean {
  if (aHex.length !== bHex.length || aHex.length === 0) return false;
  return timingSafeEqual(Buffer.from(aHex, 'utf8'), Buffer.from(bHex, 'utf8'));
}

const UNSAFE_FILENAME_RE = /[\0/\\]|\.\./;

/** Validates a raw client filename against path traversal, separators, null bytes, and Windows reserved names. */
export function assertSafeDropFilename(filename: string): string {
  const trimmed = filename.trim();
  if (trimmed.length === 0) fail('INVALID_INPUT', 'filename is required');
  if (trimmed === '.' || UNSAFE_FILENAME_RE.test(trimmed)) {
    fail('INVALID_INPUT', 'filename must not contain path separators, null bytes, or traversal segments');
  }
  if (WINDOWS_RESERVED_RE.test(trimmed)) {
    fail('INVALID_INPUT', 'filename uses a reserved device name');
  }
  return trimmed;
}

/** Loads or provisions a portable 32-byte AES-256 key in dataDir (0o600 permissions, zero DPAPI). */
export function resolveDropEncryptionKey(dataDir: string, overrideKey?: Buffer): Buffer {
  if (overrideKey !== undefined) {
    if (!Buffer.isBuffer(overrideKey) || overrideKey.length !== KEY_BYTES) {
      fail('INVALID_INPUT', `encryptionKey must be a ${String(KEY_BYTES)}-byte Buffer`);
    }
    return Buffer.from(overrideKey);
  }
  const keyPath = join(dataDir, KEY_FILE);
  if (existsSync(keyPath)) {
    const hex = readRegularFileSync(keyPath).toString('utf8').trim();
    const buf = Buffer.from(hex, 'hex');
    if (buf.length !== KEY_BYTES) fail('INVALID_INPUT', 'Corrupt client-drop.key length');
    return buf;
  }
  mkdirSync(dirname(keyPath), { recursive: true });
  const fresh = randomBytes(KEY_BYTES);
  writeAtomicFile(keyPath, `${fresh.toString('hex')}\n`);
  try {
    chmodSync(keyPath, 0o600);
  } catch {
    // intentional-fallback: chmod on Windows filesystems may be a no-op
  }
  return fresh;
}

/** Encrypts plaintext bytes using authenticated AES-256-GCM with a fresh 96-bit IV and AAD. */
export function encryptDropBytes(
  plaintext: Buffer,
  key: Buffer,
  aad: string,
): EncryptedDropPayload {
  if (key.length !== KEY_BYTES) fail('INVALID_INPUT', 'Invalid AES-256 key length');
  const iv = randomBytes(GCM_IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    algorithm: 'aes-256-gcm',
    ivBase64: iv.toString('base64'),
    authTagBase64: authTag.toString('base64'),
    ciphertextBase64: ciphertext.toString('base64'),
    aad,
    plaintextSha256: toHex(sha256(plaintext)),
    plaintextBytes: plaintext.length,
  };
}

/** Decrypts and authenticates an AES-256-GCM encrypted drop payload; fails closed on any tamper. */
export function decryptDropBytes(payload: EncryptedDropPayload, key: Buffer): Buffer {
  if (key.length !== KEY_BYTES) fail('INVALID_INPUT', 'Invalid AES-256 key length');
  const iv = Buffer.from(payload.ivBase64, 'base64');
  const authTag = Buffer.from(payload.authTagBase64, 'base64');
  const ciphertext = Buffer.from(payload.ciphertextBase64, 'base64');
  if (iv.length !== GCM_IV_BYTES || authTag.length !== GCM_TAG_BYTES) {
    fail('INVALID_INPUT', 'Malformed AES-256-GCM IV or authentication tag');
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(Buffer.from(payload.aad, 'utf8'));
    decipher.setAuthTag(authTag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    if (toHex(sha256(plaintext)) !== payload.plaintextSha256) {
      fail('INVALID_INPUT', 'Decrypted payload hash mismatch');
    }
    return plaintext;
  } catch {
    fail('INVALID_INPUT', 'AES-256-GCM authentication failed (ciphertext or AAD tampered)');
  }
}

const TOKENS_FILE = 'client-drop-tokens.json';
const VAULT_FILE = 'client-drop-vault.json';
const MAX_STORE_BYTES = 8 * 1024 * 1024;

function readJsonStore<T>(filePath: string, arrayKey: string, empty: T): T {
  if (!existsSync(filePath)) return empty;
  const parsed: unknown = JSON.parse(readBoundedUtf8(filePath, MAX_STORE_BYTES));
  assertSafeJsonObject(parsed);
  const rec = parsed as Record<string, unknown> | null;
  if (rec === null || typeof rec !== 'object' || !Array.isArray(rec[arrayKey])) {
    fail('INVALID_INPUT', `Corrupt store file: ${filePath}`);
  }
  return parsed as T;
}

/** Loads persisted client drop token records (hashed only). */
export function loadClientDropTokens(dataDir: string): ClientDropTokenStore {
  return readJsonStore<ClientDropTokenStore>(join(dataDir, TOKENS_FILE), 'tokens', {
    schemaVersion: CLIENT_DROP_TOKENS_SCHEMA,
    tokens: [],
  });
}

/** Loads persisted encrypted client drop vault records. */
export function loadClientDropVault(dataDir: string): ClientDropVaultStore {
  return readJsonStore<ClientDropVaultStore>(join(dataDir, VAULT_FILE), 'drops', {
    schemaVersion: CLIENT_DROP_VAULT_SCHEMA,
    drops: [],
  });
}

/** Atomically saves hashed client drop token store. */
export function saveTokenStore(dataDir: string, tokens: readonly ClientDropTokenRecord[]): void {
  writeJsonAtomic(join(dataDir, TOKENS_FILE), { schemaVersion: CLIENT_DROP_TOKENS_SCHEMA, tokens });
}

/** Atomically saves encrypted client drop vault store. */
export function saveVaultStore(dataDir: string, drops: readonly ClientDropVaultRecord[]): void {
  writeJsonAtomic(join(dataDir, VAULT_FILE), { schemaVersion: CLIENT_DROP_VAULT_SCHEMA, drops });
}

/** Fail-closed client ACL check with workstation-attributed audit logging on denial. */
export function assertDropAcl(
  dataDir: string,
  seat: FirmSeat,
  clientId: string,
  meta: { readonly workstation: string; readonly nowIso: string },
): void {
  const decision = canSeatViewClient(loadClientAclState(dataDir), seat, clientId, meta.nowIso);
  if (decision.allowed) return;
  appendClientAccessAudit(dataDir, {
    seatId: seat.seatId,
    clientId,
    action: 'denied',
    detail: `Client drop ACL denied: ${decision.reason}`,
    workstation: meta.workstation,
    timestamp: meta.nowIso,
  });
  fail('NOT_ALLOWED', `Access denied for client ${clientId}: ${decision.reason}`);
}
