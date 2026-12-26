/**
 * Hash-chain, key-binding, revocation-timeline, and Ed25519 signature verification
 * for the Preparer Sign-Off Ledger (sovereign.signoff-ledger.v1).
 */
import { canonicalJson } from './helpers.ts';
import { deriveKeyId, verifyPayloadSignature } from './keyfile.ts';
import { computeSignOffRecordHash, extractUnsignedPayload, parseIsoMs } from './ledger.ts';
import {
  SIGNING_LEDGER_GENESIS,
  SIGNING_LEDGER_SCHEMA,
  SIGNING_RECORD_SCHEMA,
  VALID_MILESTONE_TYPES,
  type KeyRegistryEntry,
  type MilestoneType,
  type MilestoneVerificationResult,
  type SignOffChainVerification,
  type SignOffLedger,
  type SignOffRecord,
  type SignOffVerificationIssue,
} from './types.ts';

const SHA256_HEX_RE = /^[a-f0-9]{64}$/;

interface RecordVerifyContext {
  readonly record: SignOffRecord;
  readonly index: number;
  readonly expectedPrevHash: string;
  readonly keyMap: ReadonlyMap<string, KeyRegistryEntry>;
  readonly issues: SignOffVerificationIssue[];
}

function indexKeys(
  keys: readonly KeyRegistryEntry[],
  issues: SignOffVerificationIssue[],
): Map<string, KeyRegistryEntry> {
  const map = new Map<string, KeyRegistryEntry>();
  for (const k of keys) {
    if (map.has(k.keyId)) {
      issues.push({ code: 'DUPLICATE_KEY_ID', message: `Duplicate keyId in registry: ${k.keyId}` });
      continue;
    }
    if (deriveKeyId(k.publicKeyPem) !== k.keyId) {
      issues.push({ code: 'KEY_ID_MISMATCH', message: `Registered keyId ${k.keyId} does not match publicKeyPem.` });
    }
    if (k.revokedAt !== undefined && !Number.isFinite(parseIsoMs(k.revokedAt))) {
      issues.push({ code: 'INVALID_TIMESTAMP', message: `Registered key ${k.keyId} has an invalid revokedAt timestamp.` });
    }
    map.set(k.keyId, k);
  }
  return map;
}

function verifyRevocationWindow(
  rec: SignOffRecord,
  entry: KeyRegistryEntry,
  index: number,
  issues: SignOffVerificationIssue[],
): void {
  const signedMs = parseIsoMs(rec.signedAt);
  if (!Number.isFinite(signedMs)) {
    issues.push({ code: 'INVALID_TIMESTAMP', message: 'Record signedAt is not a valid ISO-8601 timestamp.', recordId: rec.recordId, index });
    return;
  }
  if (entry.revokedAt === undefined) return;
  const revokedMs = parseIsoMs(entry.revokedAt);
  if (!Number.isFinite(revokedMs) || signedMs >= revokedMs) {
    issues.push({
      code: 'KEY_REVOKED_BEFORE_SIGNOFF',
      message: `Key ${rec.keyId} was revoked at ${entry.revokedAt} before signedAt ${rec.signedAt}.`,
      recordId: rec.recordId,
      index,
    });
  }
}

function verifyRecordKeyBinding(ctx: RecordVerifyContext): void {
  const { record: rec, index, keyMap, issues } = ctx;
  const entry = keyMap.get(rec.keyId);
  if (entry === undefined) {
    issues.push({ code: 'UNKNOWN_KEY', message: `Unknown signing key: ${rec.keyId}`, recordId: rec.recordId, index });
    return;
  }
  if (entry.publicKeyPem !== rec.publicKeyPem || deriveKeyId(rec.publicKeyPem) !== rec.keyId) {
    issues.push({ code: 'PUBLIC_KEY_MISMATCH', message: 'Record publicKeyPem does not match registered key.', recordId: rec.recordId, index });
  }
  if (entry.preparerId !== rec.preparerId) {
    issues.push({ code: 'PREPARER_MISMATCH', message: 'Record preparerId does not match registered key.', recordId: rec.recordId, index });
  }
  verifyRevocationWindow(rec, entry, index, issues);
}

function verifySingleRecord(ctx: RecordVerifyContext): void {
  const { record: rec, index, expectedPrevHash, issues } = ctx;
  const recSchema: string = rec.schema;
  if (recSchema !== SIGNING_RECORD_SCHEMA) {
    issues.push({ code: 'INVALID_SCHEMA', message: `Unexpected record schema: ${recSchema}`, recordId: rec.recordId, index });
  }
  if (!VALID_MILESTONE_TYPES.has(rec.milestoneType)) {
    issues.push({ code: 'INVALID_MILESTONE', message: `Invalid milestoneType: ${rec.milestoneType}`, recordId: rec.recordId, index });
  }
  if (!SHA256_HEX_RE.test(rec.targetSha256)) {
    issues.push({ code: 'INVALID_TARGET_HASH', message: 'Invalid targetSha256 digest.', recordId: rec.recordId, index });
  }
  if (rec.prevHash !== expectedPrevHash) {
    issues.push({ code: 'BROKEN_HASH_LINK', message: 'prevHash does not match preceding recordHash.', recordId: rec.recordId, index });
  }
  if (computeSignOffRecordHash(rec) !== rec.recordHash) {
    issues.push({ code: 'RECORD_HASH_MISMATCH', message: 'Recomputed recordHash does not match stored recordHash.', recordId: rec.recordId, index });
  }
  verifyRecordKeyBinding(ctx);
  const payloadJson = canonicalJson(extractUnsignedPayload(rec));
  if (!verifyPayloadSignature(rec.publicKeyPem, payloadJson, rec.signatureBase64)) {
    issues.push({ code: 'INVALID_SIGNATURE', message: 'Ed25519 signature verification failed.', recordId: rec.recordId, index });
  }
}

/** Verify the entire sign-off ledger hash chain, key bindings, revocation timelines, and Ed25519 signatures. */
export function verifySignOffChain(ledger: SignOffLedger): SignOffChainVerification {
  const issues: SignOffVerificationIssue[] = [];
  const ledgerSchema: string = ledger.schema;
  if (ledgerSchema !== SIGNING_LEDGER_SCHEMA) {
    issues.push({ code: 'INVALID_SCHEMA', message: `Unsupported ledger schema: ${ledgerSchema}` });
  }
  const keyMap = indexKeys(ledger.keys, issues);
  let prevHash = SIGNING_LEDGER_GENESIS;
  for (let i = 0; i < ledger.records.length; i += 1) {
    const record = ledger.records[i] as SignOffRecord;
    verifySingleRecord({ record, index: i, expectedPrevHash: prevHash, keyMap, issues });
    prevHash = record.recordHash;
  }
  return {
    valid: issues.length === 0,
    recordCount: ledger.records.length,
    keyCount: ledger.keys.length,
    issues,
  };
}

/** Verify that a specific milestone and target SHA-256 digest has a valid, un-tampered sign-off in the ledger. */
export function verifyMilestoneSignOff(
  ledger: SignOffLedger,
  query: { readonly milestoneType: MilestoneType; readonly targetSha256: string },
): MilestoneVerificationResult {
  const target = query.targetSha256.trim().toLowerCase();
  const chain = verifySignOffChain(ledger);
  if (!chain.valid) {
    return { verified: false, chainValid: false, issues: chain.issues };
  }
  const matching = [...ledger.records]
    .reverse()
    .find((r) => r.milestoneType === query.milestoneType && r.targetSha256 === target);
  if (matching === undefined) {
    return { verified: false, chainValid: true, issues: [] };
  }
  return { verified: true, chainValid: true, matchingRecord: matching, issues: [] };
}
