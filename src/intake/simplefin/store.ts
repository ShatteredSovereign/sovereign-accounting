/**
 * Encrypted local persistence for a claimed SimpleFIN Access URL.
 * Uses AES-256-GCM (same pattern as client-drop). The Access URL is never written in plaintext.
 */
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readRegularFileSync, writeAtomicFile } from '../../backup/fs-safe.ts';
import { fail } from '../../core/errors.ts';
import {
  decryptDropBytes,
  encryptDropBytes,
  resolveDropEncryptionKey,
  type EncryptedDropPayload,
} from '../client-drop-crypto.ts';
import { assertSafeSimpleFinUrl } from '../bank-feed/ssrf.ts';
import type { SimpleFinNetworkPolicy } from '../bank-feed/types.ts';

const STORE_DIR = '.sa-bank-feed';
const ACCESS_FILE = 'simplefin-access.enc.json';
const AAD = 'sovereign.simplefin-access.v1';
const SCHEMA = 'sovereign.simplefin-access.v1';

interface SimpleFinAccessStoreFile {
  readonly schemaVersion: typeof SCHEMA;
  readonly claimedAt: string;
  readonly payload: EncryptedDropPayload;
}

/** Directory that holds the encrypted Access URL and the bank-feed dedupe ledger. */
export function bankFeedStoreDir(booksPath: string): string {
  return join(dirname(booksPath), STORE_DIR);
}

function accessPath(booksPath: string): string {
  return join(bankFeedStoreDir(booksPath), ACCESS_FILE);
}

function ensureStoreDir(booksPath: string): string {
  const dir = bankFeedStoreDir(booksPath);
  mkdirSync(dir, { recursive: true });
  try {
    chmodSync(dir, 0o700);
  } catch {
    // intentional-fallback: chmod on Windows filesystems may be a no-op
  }
  return dir;
}

function bankFeedKey(booksPath: string): Buffer {
  return resolveDropEncryptionKey(ensureStoreDir(booksPath));
}

function corruptStore(): never {
  fail('INVALID_INPUT', 'SimpleFIN credential store is corrupt');
}

function requireString(rec: Record<string, unknown>, key: string): string {
  const value = rec[key];
  if (typeof value !== 'string' || value === '') corruptStore();
  return value;
}

function parsePayload(value: unknown): EncryptedDropPayload {
  if (typeof value !== 'object' || value === null) corruptStore();
  const rec = value as Record<string, unknown>;
  if (rec['algorithm'] !== 'aes-256-gcm' || typeof rec['plaintextBytes'] !== 'number') corruptStore();
  return {
    algorithm: 'aes-256-gcm',
    ivBase64: requireString(rec, 'ivBase64'),
    authTagBase64: requireString(rec, 'authTagBase64'),
    ciphertextBase64: requireString(rec, 'ciphertextBase64'),
    aad: requireString(rec, 'aad'),
    plaintextSha256: requireString(rec, 'plaintextSha256'),
    plaintextBytes: rec['plaintextBytes'],
  };
}

function parseStoreFile(raw: string): SimpleFinAccessStoreFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    corruptStore();
  }
  if (typeof parsed !== 'object' || parsed === null) corruptStore();
  const rec = parsed as Record<string, unknown>;
  if (rec['schemaVersion'] !== SCHEMA || typeof rec['claimedAt'] !== 'string') corruptStore();
  return {
    schemaVersion: SCHEMA,
    claimedAt: rec['claimedAt'],
    payload: parsePayload(rec['payload']),
  };
}

/** Encrypts and stores a claimed Access URL. Returns only a claimed-at timestamp. */
export async function saveSimpleFinAccessUrl(
  booksPath: string,
  accessUrl: string,
  policy: SimpleFinNetworkPolicy = {},
): Promise<{ readonly claimed: true; readonly claimedAt: string }> {
  await assertSafeSimpleFinUrl(accessUrl, policy, 'access');
  const key = bankFeedKey(booksPath);
  const payload = encryptDropBytes(Buffer.from(accessUrl, 'utf8'), key, AAD);
  const claimedAt = new Date().toISOString();
  const file: SimpleFinAccessStoreFile = { schemaVersion: SCHEMA, claimedAt, payload };
  writeAtomicFile(accessPath(booksPath), `${JSON.stringify(file)}\n`);
  try {
    chmodSync(accessPath(booksPath), 0o600);
  } catch {
    // intentional-fallback: chmod on Windows filesystems may be a no-op
  }
  return { claimed: true, claimedAt };
}

/** Loads and decrypts the stored Access URL. Callers must not print the return value. */
export async function loadSimpleFinAccessUrl(
  booksPath: string,
  policy: SimpleFinNetworkPolicy = {},
): Promise<string> {
  const path = accessPath(booksPath);
  if (!existsSync(path)) fail('NOT_FOUND', 'No SimpleFIN Access URL is stored; claim a Setup Token first');
  const file = parseStoreFile(readRegularFileSync(path).toString('utf8'));
  const key = bankFeedKey(booksPath);
  const accessUrl = decryptDropBytes(file.payload, key).toString('utf8');
  await assertSafeSimpleFinUrl(accessUrl, policy, 'access');
  return accessUrl;
}

/** True when an encrypted Access URL is present. Never returns the URL itself. */
export function hasSimpleFinAccessUrl(booksPath: string): boolean {
  return existsSync(accessPath(booksPath));
}

/** Claim timestamp for UI/CLI status, or null when nothing is stored. */
export function simpleFinClaimedAt(booksPath: string): string | null {
  const path = accessPath(booksPath);
  if (!existsSync(path)) return null;
  try {
    return parseStoreFile(readRegularFileSync(path).toString('utf8')).claimedAt;
  } catch {
    return null;
  }
}
