/**
 * Portable Client E-Signature Engine for Form 8879 (IRS e-file Signature Authorization)
 * and CPA Engagement Letters (FM-006, FM-012, FM-014, FM-026, FM-029).
 * Uses Node built-in Ed25519 + SHA-256 + canonical JSON; zero third-party SaaS lock-in, zero DPAPI.
 */
import {
  createPublicKey,
  generateKeyPairSync,
  randomUUID,
  sign,
  verify,
} from 'node:crypto';
import { existsSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import {
  appendClientAccessAudit,
  canSeatViewClient,
  loadClientAclState,
} from '../acl/index.ts';
import { fail } from '../core/errors.ts';
import { sha256, toHex } from '../core/hash.ts';
import type { FirmSeat } from '../firm-server/types.ts';
import { readBoundedUtf8, writeJsonAtomic } from '../modules/fs-atomic.ts';
import { assertSafeJsonObject, assertVisibleText, canonicalJson } from '../signing/helpers.ts';
import { deriveKeyId } from '../signing/keyfile.ts';
import { assertValidTaxYear, isEsignDocumentKind, isEsignSignerRole } from './statutory.ts';
import {
  ESIGN_ENVELOPE_SCHEMA,
  ESIGN_STORE_SCHEMA,
  type EsignAttestation,
  type EsignDocumentPacket,
  type EsignEnvelope,
  type EsignStoreState,
  type EsignVerifyResult,
} from './types.ts';

const ESIGN_FILE = 'practice-esign.json';
const MAX_ESIGN_STORE_BYTES = 8 * 1024 * 1024;
const MAX_TITLE_CHARS = 240;
const MAX_BODY_BYTES = 256 * 1024;

const DEFAULT_CONSENT_STATEMENT =
  'I consent to sign this document electronically and attest under penalties of perjury that the signature and details above are true and authorized.';

import type {
  PortableEsignKeyPair,
  SignEsignPacketInput,
  SignEsignPacketResult,
} from './inputs.ts';

/** Generates a fresh portable Ed25519 keypair (PEM-encoded, zero DPAPI). */
export function generateEsignKeyPair(): PortableEsignKeyPair {
  const pair = generateKeyPairSync('ed25519');
  const publicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const privateKeyPem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  return { keyId: deriveKeyId(publicKeyPem), publicKeyPem, privateKeyPem };
}

function esignPath(dataDir: string): string {
  return join(dataDir, ESIGN_FILE);
}

/** Loads persisted e-signature envelope store (or empty store if absent). */
export function loadEsignStore(dataDir: string): EsignStoreState {
  const filePath = esignPath(dataDir);
  if (!existsSync(filePath)) {
    return { schemaVersion: ESIGN_STORE_SCHEMA, envelopes: [] };
  }
  const raw = readBoundedUtf8(filePath, MAX_ESIGN_STORE_BYTES);
  const parsed: unknown = JSON.parse(raw);
  assertSafeJsonObject(parsed);
  if (typeof parsed !== 'object' || parsed === null || !Array.isArray((parsed as EsignStoreState).envelopes)) {
    fail('INVALID_INPUT', 'Corrupt practice-esign.json store');
  }
  return parsed as EsignStoreState;
}

/** Lists e-signature envelopes strictly filtered by the seat's active client ACLs. */
export function listPermittedEsignEnvelopes(
  dataDir: string,
  seat: FirmSeat,
  nowIso: string = new Date().toISOString(),
): readonly EsignEnvelope[] {
  const aclState = loadClientAclState(dataDir);
  return loadEsignStore(dataDir).envelopes.filter(
    (env) => canSeatViewClient(aclState, seat, env.packet.clientId, nowIso).allowed,
  );
}

/** Fetches a single e-signature envelope by ID with fail-closed client ACL check. */
export function getPermittedEsignEnvelope(
  dataDir: string,
  seat: FirmSeat,
  envelopeId: string,
  nowIso: string = new Date().toISOString(),
): EsignEnvelope {
  const env = loadEsignStore(dataDir).envelopes.find((e) => e.envelopeId === envelopeId);
  if (!env) fail('NOT_FOUND', `E-signature envelope not found: ${envelopeId}`);
  const aclState = loadClientAclState(dataDir);
  const decision = canSeatViewClient(aclState, seat, env.packet.clientId, nowIso);
  if (!decision.allowed) {
    fail('NOT_ALLOWED', `Access denied for client ${env.packet.clientId}: ${decision.reason}`);
  }
  return env;
}

function buildSignablePayload(parts: {
  readonly envelopeId: string;
  readonly packet: EsignDocumentPacket;
  readonly contentSha256: string;
  readonly attestation: EsignAttestation;
  readonly keyId: string;
}): Record<string, unknown> {
  return {
    schemaVersion: ESIGN_ENVELOPE_SCHEMA,
    envelopeId: parts.envelopeId,
    packet: parts.packet,
    contentSha256: parts.contentSha256,
    attestation: parts.attestation,
    keyId: parts.keyId,
  };
}

function assertCleanField(value: string, label: string, maxLen: number): string {
  const clean = assertVisibleText(value.trim(), label);
  if (clean.length === 0) fail('INVALID_INPUT', `${label} is required`);
  if (clean.length > maxLen) {
    fail('INVALID_INPUT', `${label} exceeds maximum length of ${String(maxLen)} characters`);
  }
  return clean;
}

function buildValidatedPacket(input: SignEsignPacketInput): EsignDocumentPacket {
  if (!isEsignDocumentKind(input.documentKind)) fail('INVALID_INPUT', 'Unsupported documentKind');
  const clientId = assertCleanField(input.clientId, 'clientId', 120);
  const taxYear = assertValidTaxYear(input.taxYear);
  const documentTitle = assertCleanField(input.documentTitle, 'documentTitle', MAX_TITLE_CHARS);
  const documentBody = assertVisibleText(input.documentBody, 'documentBody');
  if (documentBody.trim().length === 0) fail('INVALID_INPUT', 'documentBody is required');
  if (Buffer.byteLength(documentBody, 'utf8') > MAX_BODY_BYTES) {
    fail('INVALID_INPUT', `documentBody exceeds ${String(MAX_BODY_BYTES)} bytes`);
  }
  return { clientId, taxYear, documentKind: input.documentKind, documentTitle, documentBody };
}

function buildValidatedAttestation(
  input: SignEsignPacketInput,
  meta: { readonly workstation: string; readonly nowIso: string },
): EsignAttestation {
  if (!input.consentChecked) {
    fail('INVALID_INPUT', 'Explicit signer consent checkbox is required');
  }
  if (!isEsignSignerRole(input.signerRole)) fail('INVALID_INPUT', 'Unsupported signerRole');
  const signerName = assertCleanField(input.signerName, 'signerName', 160);
  const signerIp = assertVisibleText((input.signerIp ?? '127.0.0.1').trim() || '127.0.0.1', 'signerIp');
  const consentStatement = assertCleanField(
    input.consentStatement ?? DEFAULT_CONSENT_STATEMENT,
    'consentStatement',
    600,
  );
  return {
    signerName,
    signerRole: input.signerRole,
    signedAtUtc: meta.nowIso,
    signerIp,
    workstation: meta.workstation,
    consentChecked: true,
    consentStatement,
  };
}

function assertEsignAcl(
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
    detail: `E-sign denied: ${decision.reason}`,
    workstation: meta.workstation,
    timestamp: meta.nowIso,
  });
  fail('NOT_ALLOWED', `Access denied for client ${clientId}: ${decision.reason}`);
}

/** Creates, hashes (SHA-256), signs (Ed25519), persists, and audits an e-signature envelope. */
export function signEsignPacket(input: SignEsignPacketInput): SignEsignPacketResult {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const workstation = input.workstation?.trim() || hostname();
  const packet = buildValidatedPacket(input);
  assertEsignAcl(input.dataDir, input.seat, packet.clientId, { workstation, nowIso });

  const attestation = buildValidatedAttestation(input, { workstation, nowIso });
  const keyPair = input.keyPair ?? generateEsignKeyPair();
  const keyId = deriveKeyId(keyPair.publicKeyPem);
  const envelopeId = `esig_${randomUUID().replaceAll('-', '').slice(0, 14)}`;
  const contentSha256 = toHex(sha256(canonicalJson(packet)));
  const signable = buildSignablePayload({ envelopeId, packet, contentSha256, attestation, keyId });
  const signatureBase64 = sign(null, Buffer.from(canonicalJson(signable), 'utf8'), keyPair.privateKeyPem).toString('base64');

  const envelope: EsignEnvelope = {
    schemaVersion: ESIGN_ENVELOPE_SCHEMA,
    envelopeId,
    packet,
    contentSha256,
    attestation,
    keyId,
    publicKeyPem: keyPair.publicKeyPem,
    signatureBase64,
    issuedBySeatId: input.seat.seatId,
  };
  const store = loadEsignStore(input.dataDir);
  writeJsonAtomic(esignPath(input.dataDir), {
    schemaVersion: ESIGN_STORE_SCHEMA,
    envelopes: [envelope, ...store.envelopes],
  } satisfies EsignStoreState);
  const auditEntry = appendClientAccessAudit(input.dataDir, {
    seatId: input.seat.seatId,
    clientId: packet.clientId,
    action: 'edit',
    detail: `Signed ${packet.documentKind} (${envelopeId}) by ${attestation.signerName} [${attestation.signerRole}] sha256=${contentSha256.slice(0, 12)}`,
    workstation,
    timestamp: nowIso,
  });
  return { envelope, auditEntry };
}

function verifyEd25519Signature(envelope: EsignEnvelope): string | null {
  try {
    const pubKey = createPublicKey(envelope.publicKeyPem);
    const signable = buildSignablePayload({
      envelopeId: envelope.envelopeId,
      packet: envelope.packet,
      contentSha256: envelope.contentSha256,
      attestation: envelope.attestation,
      keyId: envelope.keyId,
    });
    const sigBytes = Buffer.from(envelope.signatureBase64, 'base64');
    const valid = verify(null, Buffer.from(canonicalJson(signable), 'utf8'), pubKey, sigBytes);
    return valid ? null : 'Ed25519 signature verification failed (envelope tampered or key mismatch)';
  } catch {
    return 'Invalid publicKeyPem or malformed Ed25519 signature';
  }
}

/** Deterministically verifies SHA-256 content hash, key binding, consent, and Ed25519 signature. */
export function verifyEsignEnvelope(envelope: EsignEnvelope): EsignVerifyResult {
  assertSafeJsonObject(envelope);
  const reasons: string[] = [];
  const schemaVer: string = envelope.schemaVersion;
  if (schemaVer !== ESIGN_ENVELOPE_SCHEMA) reasons.push('Unsupported envelope schemaVersion');
  const computedHash = toHex(sha256(canonicalJson(envelope.packet)));
  if (computedHash !== envelope.contentSha256) {
    reasons.push('Document packet SHA-256 mismatch (document content was tampered)');
  }
  if (deriveKeyId(envelope.publicKeyPem) !== envelope.keyId) {
    reasons.push('keyId does not match publicKeyPem fingerprint');
  }
  const consentOk: unknown = envelope.attestation.consentChecked;
  if (consentOk !== true) {
    reasons.push('Signer consent attestation is missing or false');
  }
  const sigErr = verifyEd25519Signature(envelope);
  if (sigErr !== null) reasons.push(sigErr);
  return {
    ok: reasons.length === 0,
    reasons,
    envelopeId: envelope.envelopeId,
    contentSha256: computedHash,
    keyId: envelope.keyId,
  };
}
