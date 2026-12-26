/**
 * Portable Ed25519 Preparer Keyfile Engine (sovereign.preparer-key.v1).
 * Uses Node built-in node:crypto exclusively (Ed25519 + scrypt + AES-256-GCM).
 * Zero DPAPI/TPM/machine-bound encryption; private keys are never written to disk in plaintext.
 */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  scryptSync,
  sign,
  verify,
  type KeyObject,
} from 'node:crypto';
import { fail } from '../core/errors.ts';
import { assertSafeJsonObject, assertVisibleText, readSafeTextOrNull, writeJsonAtomic } from './helpers.ts';
import {
  SIGNING_KEYFILE_SCHEMA,
  type GeneratePreparerKeyInput,
  type KeyfileKdfParams,
  type PreparerKeySummary,
  type PreparerKeyfile,
  type RotatePreparerKeyInput,
} from './types.ts';

const MIN_PASSPHRASE_LENGTH = 10;
const SCRYPT_N = 16_384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEY_LEN = 32;
const SCRYPT_MAX_MEM = 64 * 1024 * 1024;
const SALT_BYTES = 16;
const GCM_IV_BYTES = 12;
const GCM_AUTH_TAG_BYTES = 16;
const MIN_SCRYPT_N = 1024;
const MAX_SCRYPT_N = 131_072;
const MAX_SCRYPT_R = 16;
const MAX_SCRYPT_P = 8;

/** Derive a deterministic key identifier from an Ed25519 public key PEM. */
export function deriveKeyId(publicKeyPem: string): string {
  const digest = createHash('sha256').update(publicKeyPem.trim(), 'utf8').digest('hex');
  return `ed25519:${digest.slice(0, 16)}`;
}

/** Normalize an optional PTIN (P + 8 digits) or 4-digit suffix into a masked 4-digit string. */
export function maskPtinLast4(ptinOrLast4: string | undefined): string | undefined {
  if (ptinOrLast4 === undefined) return undefined;
  const trimmed = assertVisibleText(ptinOrLast4.trim().toUpperCase(), 'ptinOrLast4');
  if (trimmed.length === 0) return undefined;
  if (/^P[0-9]{8}$/.test(trimmed)) return trimmed.slice(-4);
  if (/^[0-9]{4}$/.test(trimmed)) return trimmed;
  fail('INVALID_INPUT', 'PTIN must be a valid PTIN (P + 8 digits) or 4-digit masked suffix.');
}

function assertNonEmptyField(value: string, label: string): string {
  const clean = assertVisibleText(value.trim(), label);
  if (clean.length === 0) fail('INVALID_INPUT', `${label} must be a non-empty string.`);
  return clean;
}

function assertPassphrase(passphrase: string): string {
  assertVisibleText(passphrase, 'passphrase');
  if (passphrase.length < MIN_PASSPHRASE_LENGTH) {
    fail('INVALID_INPUT', `Passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters.`);
  }
  return passphrase;
}

function buildKeyfileAad(schema: string, keyId: string, preparerId: string): Buffer {
  return Buffer.from(`${schema}|${keyId}|${preparerId}`, 'utf8');
}

function isPowerOfTwo(n: number): boolean {
  return Number.isInteger(n) && n >= MIN_SCRYPT_N && (n & (n - 1)) === 0;
}

function isIntInRange(value: number, min: number, max: number): boolean {
  return Number.isInteger(value) && value >= min && value <= max;
}

function assertValidKdfParams(kdf: KeyfileKdfParams): void {
  const name: string = kdf.name;
  const okN = isPowerOfTwo(kdf.N) && kdf.N <= MAX_SCRYPT_N;
  const okBounds = isIntInRange(kdf.r, 1, MAX_SCRYPT_R) && isIntInRange(kdf.p, 1, MAX_SCRYPT_P);
  if (name !== 'scrypt' || !okN || !okBounds || kdf.keyLen !== SCRYPT_KEY_LEN) {
    fail('INVALID_INPUT', 'Keyfile KDF parameters are invalid or outside safe bounds.');
  }
}

function encryptPrivateKeyPem(
  privateKeyPem: string,
  passphrase: string,
  aad: Buffer,
): { kdf: KeyfileKdfParams; cipher: PreparerKeyfile['cipher'] } {
  const salt = randomBytes(SALT_BYTES);
  const derived = scryptSync(passphrase, salt, SCRYPT_KEY_LEN, {
    N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, maxmem: SCRYPT_MAX_MEM,
  });
  const iv = randomBytes(GCM_IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', derived, iv);
  cipher.setAAD(aad);
  const encrypted = Buffer.concat([cipher.update(privateKeyPem, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  derived.fill(0);
  return {
    kdf: { name: 'scrypt', saltBase64: salt.toString('base64'), N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, keyLen: SCRYPT_KEY_LEN },
    cipher: {
      name: 'aes-256-gcm',
      ivBase64: iv.toString('base64'),
      authTagBase64: authTag.toString('base64'),
      ciphertextBase64: encrypted.toString('base64'),
    },
  };
}

/** Extract public (non-secret) summary metadata from a keyfile. */
export function summarizePreparerKeyfile(keyfile: PreparerKeyfile): PreparerKeySummary {
  return {
    keyId: keyfile.keyId,
    preparerId: keyfile.preparerId,
    preparerName: keyfile.preparerName,
    ...(keyfile.ptinLast4 !== undefined ? { ptinLast4: keyfile.ptinLast4 } : {}),
    publicKeyPem: keyfile.publicKeyPem,
    createdAt: keyfile.createdAt,
    ...(keyfile.rotatedFromKeyId !== undefined ? { rotatedFromKeyId: keyfile.rotatedFromKeyId } : {}),
  };
}

/** Generate a new portable Ed25519 preparer keyfile encrypted with scrypt + AES-256-GCM. */
export function generatePreparerKeyfile(
  input: GeneratePreparerKeyInput,
): { readonly keyfile: PreparerKeyfile; readonly summary: PreparerKeySummary } {
  const preparerId = assertNonEmptyField(input.preparerId, 'preparerId');
  const preparerName = assertNonEmptyField(input.preparerName, 'preparerName');
  const passphrase = assertPassphrase(input.passphrase);
  const ptinLast4 = maskPtinLast4(input.ptinOrLast4);
  const createdAt = input.createdAt ?? new Date().toISOString();
  if (Number.isNaN(Date.parse(createdAt))) fail('INVALID_INPUT', 'createdAt must be a valid ISO-8601 timestamp.');

  const pair = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const keyId = deriveKeyId(pair.publicKey);
  const aad = buildKeyfileAad(SIGNING_KEYFILE_SCHEMA, keyId, preparerId);
  const { kdf, cipher } = encryptPrivateKeyPem(pair.privateKey, passphrase, aad);

  const keyfile: PreparerKeyfile = {
    schema: SIGNING_KEYFILE_SCHEMA,
    keyId,
    preparerId,
    preparerName,
    ...(ptinLast4 !== undefined ? { ptinLast4 } : {}),
    algorithm: 'ed25519',
    publicKeyPem: pair.publicKey,
    createdAt,
    ...(input.rotatedFromKeyId !== undefined ? { rotatedFromKeyId: assertNonEmptyField(input.rotatedFromKeyId, 'rotatedFromKeyId') } : {}),
    kdf,
    cipher,
  };
  return { keyfile, summary: summarizePreparerKeyfile(keyfile) };
}

/** Validate keyfile envelope structure before decryption. */
function assertKeyfileIdentity(kf: Partial<PreparerKeyfile>): void {
  if (kf.schema !== SIGNING_KEYFILE_SCHEMA || kf.algorithm !== 'ed25519') {
    fail('INVALID_INPUT', 'Unsupported keyfile schema or algorithm.');
  }
  if (typeof kf.keyId !== 'string' || typeof kf.publicKeyPem !== 'string' || typeof kf.preparerId !== 'string') {
    fail('INVALID_INPUT', 'Keyfile is missing required identity or public key fields.');
  }
  if (deriveKeyId(kf.publicKeyPem) !== kf.keyId) {
    fail('INVALID_INPUT', 'Keyfile keyId does not match publicKeyPem fingerprint.');
  }
}

/** Validate portable preparer keyfile structure, identity fingerprint, and KDF/cipher bounds. */
export function assertValidKeyfileStructure(raw: unknown): PreparerKeyfile {
  assertSafeJsonObject(raw);
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    fail('INVALID_INPUT', 'Keyfile must be a JSON object.');
  }
  const kf = raw as Partial<PreparerKeyfile>;
  assertKeyfileIdentity(kf);
  const cipherName: string | undefined = kf.cipher?.name;
  if (!kf.kdf || cipherName !== 'aes-256-gcm') {
    fail('INVALID_INPUT', 'Keyfile is missing valid kdf or cipher parameters.');
  }
  assertValidKdfParams(kf.kdf);
  return kf as PreparerKeyfile;
}

/** Decrypt a portable preparer keyfile into an in-memory Ed25519 private KeyObject. */
export function decryptPreparerPrivateKey(keyfile: PreparerKeyfile, passphrase: string): KeyObject {
  const valid = assertValidKeyfileStructure(keyfile);
  if (passphrase.length === 0) fail('INVALID_INPUT', 'Passphrase is required to unlock preparer keyfile.');
  const salt = Buffer.from(valid.kdf.saltBase64, 'base64');
  const iv = Buffer.from(valid.cipher.ivBase64, 'base64');
  const authTag = Buffer.from(valid.cipher.authTagBase64, 'base64');
  if (iv.length !== GCM_IV_BYTES || authTag.length !== GCM_AUTH_TAG_BYTES) {
    fail('INVALID_INPUT', 'Keyfile cipher IV or GCM authentication tag has an invalid length.');
  }
  const ciphertext = Buffer.from(valid.cipher.ciphertextBase64, 'base64');
  const derived = scryptSync(passphrase, salt, valid.kdf.keyLen, {
    N: valid.kdf.N, r: valid.kdf.r, p: valid.kdf.p, maxmem: SCRYPT_MAX_MEM,
  });
  try {
    const decipher = createDecipheriv('aes-256-gcm', derived, iv);
    decipher.setAAD(buildKeyfileAad(valid.schema, valid.keyId, valid.preparerId));
    decipher.setAuthTag(authTag);
    const pem = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    return createPrivateKey({ key: pem, format: 'pem', type: 'pkcs8' });
  } catch {
    fail('INVALID_INPUT', 'Failed to decrypt preparer keyfile: wrong passphrase or tampered keyfile.');
  } finally {
    derived.fill(0);
  }
}

/**
 * Rotate a preparer signing key.
 * If previousKeyfile + previousPassphrase are provided, verifies control of the old key first.
 * Otherwise supports emergency dead-PC rotation using previousKeyId alone.
 */
export function rotatePreparerKey(
  input: RotatePreparerKeyInput,
): { readonly keyfile: PreparerKeyfile; readonly summary: PreparerKeySummary } {
  const previousKeyId = assertNonEmptyField(input.previousKeyId, 'previousKeyId');
  if (input.previousKeyfile !== undefined) {
    if (input.previousKeyfile.keyId !== previousKeyId) {
      fail('INVALID_INPUT', 'previousKeyfile.keyId does not match previousKeyId.');
    }
    if (input.previousPassphrase === undefined) {
      fail('INVALID_INPUT', 'previousPassphrase is required when verifying previousKeyfile during rotation.');
    }
    decryptPreparerPrivateKey(input.previousKeyfile, input.previousPassphrase);
  }
  return generatePreparerKeyfile({
    preparerId: input.preparerId,
    preparerName: input.preparerName,
    passphrase: input.newPassphrase,
    ...(input.ptinOrLast4 !== undefined ? { ptinOrLast4: input.ptinOrLast4 } : {}),
    ...(input.createdAt !== undefined ? { createdAt: input.createdAt } : {}),
    rotatedFromKeyId: previousKeyId,
  });
}

/** Sign canonical UTF-8 payload bytes using an encrypted portable keyfile. */
export function signPayloadWithKeyfile(keyfile: PreparerKeyfile, passphrase: string, canonicalPayload: string): string {
  const privateKey = decryptPreparerPrivateKey(keyfile, passphrase);
  const sig = sign(null, Buffer.from(canonicalPayload, 'utf8'), privateKey);
  return sig.toString('base64');
}

/** Verify an Ed25519 base64 signature over canonical UTF-8 payload bytes. */
export function verifyPayloadSignature(publicKeyPem: string, canonicalPayload: string, signatureBase64: string): boolean {
  try {
    const publicKey = createPublicKey({ key: publicKeyPem, format: 'pem', type: 'spki' });
    const sigBuf = Buffer.from(signatureBase64, 'base64');
    return verify(null, Buffer.from(canonicalPayload, 'utf8'), publicKey, sigBuf);
  } catch {
    // intentional-fallback: malformed PEM or signature fails closed as false
    return false;
  }
}

/** Atomically save a portable encrypted preparer keyfile to disk (0o600, symlink-safe). */
export function savePreparerKeyfile(filePath: string, keyfile: PreparerKeyfile): void {
  assertValidKeyfileStructure(keyfile);
  writeJsonAtomic(filePath, keyfile);
}

/** Safely load and structurally validate a portable encrypted preparer keyfile from disk. */
export function loadPreparerKeyfile(filePath: string): PreparerKeyfile {
  const raw = readSafeTextOrNull(filePath);
  if (raw === null) fail('INVALID_INPUT', `Preparer keyfile not found: ${filePath}`);
  const parsed: unknown = JSON.parse(raw);
  return assertValidKeyfileStructure(parsed);
}
