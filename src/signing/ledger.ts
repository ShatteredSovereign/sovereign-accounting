/**
 * Append-only Hash-Chained Preparer Sign-Off Ledger (sovereign.signoff-ledger.v1).
 * Uses RFC 8785 canonical JSON + SHA-256 + Ed25519 signatures.
 * Preserves all historical public keys so records signed before a key rotation or revocation
 * continue to verify forever while post-revocation signing is rejected.
 */
import { createHash, randomUUID } from 'node:crypto';
import { assertVisibleText, canonicalJson } from './helpers.ts';
import { fail } from '../core/errors.ts';
import { deriveKeyId, signPayloadWithKeyfile, summarizePreparerKeyfile } from './keyfile.ts';
import {
  SIGNING_LEDGER_GENESIS,
  SIGNING_LEDGER_SCHEMA,
  SIGNING_RECORD_SCHEMA,
  VALID_MILESTONE_TYPES,
  type AppendSignOffInput,
  type KeyRegistryEntry,
  type PreparerKeySummary,
  type PreparerKeyfile,
  type SignOffLedger,
  type SignOffPayload,
  type SignOffRecord,
} from './types.ts';

const SHA256_HEX_RE = /^[a-f0-9]{64}$/;

/** Create a new empty sign-off ledger manifest. */
export function createEmptySignOffLedger(): SignOffLedger {
  return { schema: SIGNING_LEDGER_SCHEMA, keys: [], records: [] };
}

function sha256Canonical(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex');
}

/** Parse an ISO-8601 timestamp to epoch milliseconds, returning NaN when invalid. */
export function parseIsoMs(ts: string): number {
  const ms = Date.parse(ts);
  return Number.isFinite(ms) ? ms : Number.NaN;
}

function assertValidTimestamp(ts: string, label: string): string {
  if (!Number.isFinite(parseIsoMs(ts))) {
    fail('INVALID_INPUT', `${label} must be a valid ISO-8601 timestamp.`);
  }
  return ts;
}

function assertValidSha256(hash: string, label: string): string {
  const clean = hash.trim().toLowerCase();
  if (!SHA256_HEX_RE.test(clean)) {
    fail('INVALID_INPUT', `${label} must be a 64-character lowercase SHA-256 hex digest.`);
  }
  return clean;
}

/** Extract the canonical unsigned sign-off payload covered by the Ed25519 signature. */
export function extractUnsignedPayload(record: SignOffRecord): SignOffPayload {
  return {
    schema: record.schema,
    recordId: record.recordId,
    prevHash: record.prevHash,
    milestoneType: record.milestoneType,
    targetSha256: record.targetSha256,
    preparerId: record.preparerId,
    preparerName: record.preparerName,
    ...(record.ptinLast4 !== undefined ? { ptinLast4: record.ptinLast4 } : {}),
    ...(record.clientUuid !== undefined ? { clientUuid: record.clientUuid } : {}),
    ...(record.clientNumber !== undefined ? { clientNumber: record.clientNumber } : {}),
    ...(record.period !== undefined ? { period: record.period } : {}),
    ...(record.note !== undefined ? { note: record.note } : {}),
    publicKeyPem: record.publicKeyPem,
    keyId: record.keyId,
    signedAt: record.signedAt,
  };
}

/** Compute the RFC 8785 canonical SHA-256 hash of a sign-off record (excluding recordHash). */
export function computeSignOffRecordHash(record: Omit<SignOffRecord, 'recordHash'>): string {
  return sha256Canonical({
    ...extractUnsignedPayload(record as SignOffRecord),
    signatureBase64: record.signatureBase64,
  });
}

function toSummary(keyOrSummary: PreparerKeyfile | PreparerKeySummary): PreparerKeySummary {
  return 'cipher' in keyOrSummary ? summarizePreparerKeyfile(keyOrSummary) : keyOrSummary;
}

/** Register a preparer public key in the ledger (idempotent for exact same keyId + publicKeyPem). */
export function registerPreparerKey(
  ledger: SignOffLedger,
  keyOrSummary: PreparerKeyfile | PreparerKeySummary,
  registeredAt?: string,
): SignOffLedger {
  const summary = toSummary(keyOrSummary);
  if (deriveKeyId(summary.publicKeyPem) !== summary.keyId) {
    fail('INVALID_INPUT', 'Cannot register key: keyId does not match publicKeyPem fingerprint.');
  }
  const existing = ledger.keys.find((k) => k.keyId === summary.keyId);
  if (existing !== undefined) {
    if (existing.publicKeyPem === summary.publicKeyPem && existing.preparerId === summary.preparerId) {
      return ledger;
    }
    fail('INVALID_INPUT', `Key ${summary.keyId} is already registered with different key material.`);
  }
  const entry: KeyRegistryEntry = {
    keyId: summary.keyId,
    preparerId: summary.preparerId,
    preparerName: summary.preparerName,
    ...(summary.ptinLast4 !== undefined ? { ptinLast4: summary.ptinLast4 } : {}),
    publicKeyPem: summary.publicKeyPem,
    registeredAt: assertValidTimestamp(registeredAt ?? summary.createdAt, 'registeredAt'),
    ...(summary.rotatedFromKeyId !== undefined ? { rotatedFromKeyId: summary.rotatedFromKeyId } : {}),
  };
  return { ...ledger, keys: [...ledger.keys, entry] };
}

/**
 * Mark a registered preparer key as revoked as of revokedAt.
 * Preserves the public key in the ledger so approvals signed strictly before revokedAt still verify.
 */
export function revokePreparerKey(
  ledger: SignOffLedger,
  input: { readonly keyId: string; readonly revokedAt?: string; readonly reason: string },
): SignOffLedger {
  const revokedAt = assertValidTimestamp(input.revokedAt ?? new Date().toISOString(), 'revokedAt');
  const reason = assertVisibleText(input.reason.trim(), 'reason');
  if (reason.length === 0) fail('INVALID_INPUT', 'Revocation reason must be non-empty.');
  const idx = ledger.keys.findIndex((k) => k.keyId === input.keyId);
  if (idx < 0) fail('INVALID_INPUT', `Cannot revoke unknown key: ${input.keyId}`);
  const nextKeys = ledger.keys.map((k, i) =>
    i === idx ? { ...k, revokedAt, revocationReason: reason } : k,
  );
  return { ...ledger, keys: nextKeys };
}

/** Register a rotated replacement key and revoke its predecessor in a single immutable update. */
export function rotateLedgerPreparerKey(
  ledger: SignOffLedger,
  input: {
    readonly newKey: PreparerKeyfile | PreparerKeySummary;
    readonly revokedAt?: string;
    readonly reason?: string;
  },
): SignOffLedger {
  const summary = toSummary(input.newKey);
  if (!summary.rotatedFromKeyId) {
    fail('INVALID_INPUT', 'Rotated key must specify rotatedFromKeyId.');
  }
  const rotatedAt = assertValidTimestamp(input.revokedAt ?? summary.createdAt, 'revokedAt');
  const revoked = revokePreparerKey(ledger, {
    keyId: summary.rotatedFromKeyId,
    revokedAt: rotatedAt,
    reason: input.reason ?? `Rotated to ${summary.keyId}`,
  });
  return registerPreparerKey(revoked, summary, rotatedAt);
}

function assertKeyAuthorizedAt(
  entry: KeyRegistryEntry,
  keyfile: PreparerKeyfile,
  signedAtMs: number,
): void {
  if (entry.publicKeyPem !== keyfile.publicKeyPem || entry.preparerId !== keyfile.preparerId) {
    fail('INVALID_INPUT', 'Keyfile does not match registered key entry.');
  }
  if (entry.revokedAt !== undefined && signedAtMs >= parseIsoMs(entry.revokedAt)) {
    fail('INVALID_INPUT', `Preparer key ${entry.keyId} was revoked at ${entry.revokedAt} and cannot sign new records.`);
  }
}

function optionalVisible(value: string | undefined, label: string): string | undefined {
  if (value === undefined) return undefined;
  const clean = assertVisibleText(value.trim(), label);
  return clean.length > 0 ? clean : undefined;
}

function buildOptionalMeta(
  input: AppendSignOffInput,
): Partial<Pick<SignOffPayload, 'ptinLast4' | 'clientUuid' | 'clientNumber' | 'period' | 'note'>> {
  const clientUuid = optionalVisible(input.clientUuid, 'clientUuid');
  const clientNumber = optionalVisible(input.clientNumber, 'clientNumber');
  const period = optionalVisible(input.period, 'period');
  const note = optionalVisible(input.note, 'note');
  return {
    ...(input.keyfile.ptinLast4 !== undefined ? { ptinLast4: input.keyfile.ptinLast4 } : {}),
    ...(clientUuid !== undefined ? { clientUuid } : {}),
    ...(clientNumber !== undefined ? { clientNumber } : {}),
    ...(period !== undefined ? { period } : {}),
    ...(note !== undefined ? { note } : {}),
  };
}

/** Append a new Ed25519-signed milestone sign-off record to the hash-chained ledger. */
export function appendSignOffRecord(
  ledger: SignOffLedger,
  input: AppendSignOffInput,
): { readonly ledger: SignOffLedger; readonly record: SignOffRecord } {
  if (!VALID_MILESTONE_TYPES.has(input.milestoneType)) {
    fail('INVALID_INPUT', `Unsupported milestoneType: ${input.milestoneType}`);
  }
  const targetSha256 = assertValidSha256(input.targetSha256, 'targetSha256');
  const signedAt = assertValidTimestamp(input.signedAt ?? new Date().toISOString(), 'signedAt');
  const working = input.autoRegisterKey === true ? registerPreparerKey(ledger, input.keyfile, signedAt) : ledger;
  const registered = working.keys.find((k) => k.keyId === input.keyfile.keyId);
  if (registered === undefined) {
    fail('INVALID_INPUT', `Preparer key ${input.keyfile.keyId} is not registered in the sign-off ledger.`);
  }
  assertKeyAuthorizedAt(registered, input.keyfile, parseIsoMs(signedAt));

  const last = working.records[working.records.length - 1];
  const prevHash = last !== undefined ? last.recordHash : SIGNING_LEDGER_GENESIS;
  const payload: SignOffPayload = {
    schema: SIGNING_RECORD_SCHEMA,
    recordId: input.recordId ?? randomUUID(),
    prevHash,
    milestoneType: input.milestoneType,
    targetSha256,
    preparerId: input.keyfile.preparerId,
    preparerName: input.keyfile.preparerName,
    ...buildOptionalMeta(input),
    publicKeyPem: input.keyfile.publicKeyPem,
    keyId: input.keyfile.keyId,
    signedAt,
  };
  const signatureBase64 = signPayloadWithKeyfile(input.keyfile, input.passphrase, canonicalJson(payload));
  const recordHash = computeSignOffRecordHash({ ...payload, signatureBase64 });
  const record: SignOffRecord = { ...payload, signatureBase64, recordHash };
  return {
    ledger: { ...working, records: [...working.records, record] },
    record,
  };
}
