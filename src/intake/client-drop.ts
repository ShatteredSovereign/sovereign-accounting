/**
 * Encrypted Client Document Drop (FM-006, FM-008, FM-012, FM-016, FM-019, FM-029).
 * Per-client time-limited, single-use or bounded-use drop tokens hashed at rest with SHA-256.
 * Sanitizes untrusted filenames, notes, and text BEFORE storage, encrypts payloads at rest
 * with AES-256-GCM, and routes verified records into the ACL-gated Global Intake Tray.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import {
  appendClientAccessAudit,
  canSeatViewClient,
  loadClientAclState,
  type ClientAccessAuditEntry,
} from '../acl/index.ts';
import { fail } from '../core/errors.ts';
import { neutralizeFormulaCell } from '../export/sanitize.ts';
import type { FirmSeat } from '../firm-server/types.ts';
import { scanUntrustedText } from '../security/sanitizer.ts';
import { assertVisibleText } from '../signing/helpers.ts';
import {
  CLIENT_DROP_VAULT_SCHEMA,
  assertDropAcl,
  assertSafeDropFilename,
  decryptDropBytes,
  encryptDropBytes,
  equalTokenHash,
  hashDropToken,
  loadClientDropTokens,
  loadClientDropVault,
  resolveDropEncryptionKey,
  saveTokenStore,
  saveVaultStore,
} from './client-drop-crypto.ts';
import {
  CLIENT_DROP_TOKENS_SCHEMA,
  type ClientDropTokenRecord,
  type ClientDropTokenStore,
  type ClientDropVaultRecord,
  type ClientDropVaultStore,
  type CreateClientDropTokenInput,
  type CreateClientDropTokenResult,
  type SubmitClientDropInput,
  type SubmitClientDropResult,
} from './client-drop-types.ts';
import { fileIntakeDocument } from './tray.ts';

export {
  CLIENT_DROP_TOKENS_SCHEMA,
  loadClientDropTokens,
  loadClientDropVault,
  type ClientDropTokenRecord,
  type ClientDropTokenStore,
  type ClientDropVaultRecord,
  type ClientDropVaultStore,
  type CreateClientDropTokenInput,
  type CreateClientDropTokenResult,
  type SubmitClientDropInput,
  type SubmitClientDropResult,
};

/** Maximum allowed client drop payload size in bytes (512 KiB). */
export const MAX_CLIENT_DROP_BYTES = 512 * 1024;

const DEFAULT_TTL_HOURS = 72;
const MAX_TTL_HOURS = 720;
const MAX_TOKEN_USES = 100;
const MS_PER_HOUR = 60 * 60 * 1000;

/** Lists drop tokens strictly filtered by the seat's active client ACLs. */
export function listPermittedDropTokens(
  dataDir: string,
  seat: FirmSeat,
  nowIso: string = new Date().toISOString(),
): readonly ClientDropTokenRecord[] {
  const aclState = loadClientAclState(dataDir);
  return loadClientDropTokens(dataDir).tokens.filter(
    (t) => canSeatViewClient(aclState, seat, t.clientId, nowIso).allowed,
  );
}

function parseDropTokenParams(input: CreateClientDropTokenInput): {
  readonly clientId: string;
  readonly ttlHours: number;
  readonly maxUses: number;
  readonly label: string;
} {
  const clientId = assertVisibleText(input.clientId.trim(), 'clientId');
  if (clientId.length === 0) fail('INVALID_INPUT', 'clientId is required');
  const ttlHours = input.expiresInHours ?? DEFAULT_TTL_HOURS;
  const maxUses = input.maxUses ?? 1;
  if (!Number.isFinite(ttlHours) || ttlHours <= 0 || ttlHours > MAX_TTL_HOURS) {
    fail('INVALID_INPUT', `expiresInHours must be between 1 and ${String(MAX_TTL_HOURS)}`);
  }
  if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > MAX_TOKEN_USES) {
    fail('INVALID_INPUT', `maxUses must be an integer between 1 and ${String(MAX_TOKEN_USES)}`);
  }
  const rawLabel = (input.label ?? 'Client Document Drop').trim() || 'Client Document Drop';
  return { clientId, ttlHours, maxUses, label: neutralizeFormulaCell(assertVisibleText(rawLabel, 'label')) };
}

/** Issues a time-limited, bounded-use client drop token (only SHA-256 hash is stored). */
export function createClientDropToken(input: CreateClientDropTokenInput): CreateClientDropTokenResult {
  const params = parseDropTokenParams(input);
  const nowIso = input.nowIso ?? new Date().toISOString();
  const workstation = input.workstation?.trim() || hostname();
  assertDropAcl(input.dataDir, input.seat, params.clientId, { workstation, nowIso });

  const baseMs = Date.parse(nowIso);
  const expiresAt = new Date((Number.isFinite(baseMs) ? baseMs : Date.now()) + params.ttlHours * MS_PER_HOUR).toISOString();
  const rawToken = `cdrop_${randomBytes(24).toString('base64url')}`;
  const tokenRecord: ClientDropTokenRecord = {
    tokenId: `tok_${randomUUID().replaceAll('-', '').slice(0, 12)}`,
    clientId: params.clientId,
    label: params.label,
    tokenHash: hashDropToken(rawToken),
    createdAt: nowIso,
    expiresAt,
    maxUses: params.maxUses,
    usedCount: 0,
    revoked: false,
    revokedAt: null,
    createdBySeatId: input.seat.seatId,
    workstation,
  };
  saveTokenStore(input.dataDir, [tokenRecord, ...loadClientDropTokens(input.dataDir).tokens]);
  const auditEntry = appendClientAccessAudit(input.dataDir, {
    seatId: input.seat.seatId,
    clientId: params.clientId,
    action: 'edit',
    detail: `Issued client drop token ${tokenRecord.tokenId} (maxUses=${String(params.maxUses)}, expires=${expiresAt})`,
    workstation,
    timestamp: nowIso,
  });
  return { tokenRecord, rawToken, auditEntry };
}

/** Revokes an existing client drop token immediately with fail-closed ACL enforcement. */
export function revokeClientDropToken(input: {
  readonly dataDir: string;
  readonly seat: FirmSeat;
  readonly tokenId: string;
  readonly workstation?: string;
  readonly nowIso?: string;
}): { readonly tokenRecord: ClientDropTokenRecord; readonly auditEntry: ClientAccessAuditEntry } {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const workstation = input.workstation?.trim() || hostname();
  const store = loadClientDropTokens(input.dataDir);
  const existing = store.tokens.find((t) => t.tokenId === input.tokenId);
  if (!existing) fail('NOT_FOUND', `Drop token not found: ${input.tokenId}`);
  assertDropAcl(input.dataDir, input.seat, existing.clientId, { workstation, nowIso });

  const updated: ClientDropTokenRecord = { ...existing, revoked: true, revokedAt: nowIso };
  saveTokenStore(input.dataDir, store.tokens.map((t) => (t.tokenId === existing.tokenId ? updated : t)));
  const auditEntry = appendClientAccessAudit(input.dataDir, {
    seatId: input.seat.seatId,
    clientId: existing.clientId,
    action: 'edit',
    detail: `Revoked client drop token ${existing.tokenId}`,
    workstation,
    timestamp: nowIso,
  });
  return { tokenRecord: updated, auditEntry };
}

function validateDropTokenOrFail(store: ClientDropTokenStore, rawToken: string, nowIso: string): ClientDropTokenRecord {
  const candidateHash = hashDropToken(rawToken.trim());
  const match = store.tokens.find((t) => equalTokenHash(t.tokenHash, candidateHash));
  if (!match) fail('NOT_ALLOWED', 'Invalid or unknown client drop token');
  if (match.revoked) fail('NOT_ALLOWED', 'Client drop token has been revoked');
  const nowMs = Date.parse(nowIso);
  const expMs = Date.parse(match.expiresAt);
  if (!Number.isFinite(nowMs) || !Number.isFinite(expMs) || nowMs >= expMs) {
    fail('NOT_ALLOWED', 'Client drop token has expired');
  }
  if (match.usedCount >= match.maxUses) fail('NOT_ALLOWED', 'Client drop token usage limit has been exhausted');
  return match;
}

interface SanitizedDropPayload {
  readonly safeFilename: string;
  readonly sanitizedNote: string;
  readonly sanitizedPayload: string;
  readonly flagged: boolean;
  readonly findingCount: number;
}

function neutralizeNonEmpty(text: string): string {
  return text.length > 0 ? neutralizeFormulaCell(text) : '';
}

function sanitizeDropInputs(input: SubmitClientDropInput): SanitizedDropPayload {
  const checkedName = assertSafeDropFilename(input.filename);
  const contentText = input.contentText ?? '';
  if (Buffer.byteLength(contentText, 'utf8') > MAX_CLIENT_DROP_BYTES) {
    fail('INVALID_INPUT', `Client drop payload exceeds ${String(MAX_CLIENT_DROP_BYTES)} bytes`);
  }
  const scans = [
    scanUntrustedText(checkedName),
    scanUntrustedText(input.note ?? ''),
    scanUntrustedText(contentText),
  ] as const;
  const safeFilename = neutralizeFormulaCell(scans[0].cleanText.trim() || 'dropped-file.txt');
  return {
    safeFilename,
    sanitizedNote: neutralizeNonEmpty(scans[1].cleanText.trim()),
    sanitizedPayload: neutralizeNonEmpty(scans[2].cleanText),
    flagged: scans.some((s) => s.flagged),
    findingCount: scans.reduce((acc, s) => acc + s.findings.length, 0),
  };
}

function buildDropTraySeat(token: ClientDropTokenRecord): FirmSeat {
  return {
    seatId: token.createdBySeatId,
    username: 'client-drop',
    displayName: 'Encrypted Client Drop',
    role: 'partner',
    passwordSalt: '',
    passwordHash: '',
    allowedClientIds: [token.clientId],
    allowedModules: '*',
    active: true,
    createdAt: token.createdAt,
  };
}

/** Sanitizes, encrypts (AES-256-GCM), stores, and routes a client document drop to the Intake Tray. */
export function submitClientDrop(input: SubmitClientDropInput): SubmitClientDropResult {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const workstation = input.workstation?.trim() || hostname();
  const tokenStore = loadClientDropTokens(input.dataDir);
  const token = validateDropTokenOrFail(tokenStore, input.rawToken, nowIso);
  const clean = sanitizeDropInputs(input);
  const dropId = `drop_${randomUUID().replaceAll('-', '').slice(0, 14)}`;
  const aad = `${CLIENT_DROP_VAULT_SCHEMA}|${dropId}|${token.clientId}|${token.tokenId}`;
  const encKey = resolveDropEncryptionKey(input.dataDir, input.encryptionKey);
  const encrypted = encryptDropBytes(Buffer.from(clean.sanitizedPayload, 'utf8'), encKey, aad);
  encKey.fill(0);

  const notePrefix = `[Encrypted Drop ${dropId}]`;
  const trayResult = fileIntakeDocument({
    dataDir: input.dataDir,
    seat: buildDropTraySeat(token),
    targetClientId: token.clientId,
    filename: clean.safeFilename,
    mimeType: input.mimeType ?? 'text/plain',
    contentText: clean.sanitizedPayload,
    note: clean.sanitizedNote ? `${notePrefix} ${clean.sanitizedNote}` : notePrefix,
    source: 'client_drop',
    workstation,
    nowIso,
  });
  const dropRecord: ClientDropVaultRecord = {
    dropId,
    tokenId: token.tokenId,
    clientId: token.clientId,
    safeFilename: trayResult.item.safeFilename,
    mimeType: trayResult.item.mimeType,
    sanitizedNote: clean.sanitizedNote,
    intakeItemId: trayResult.item.itemId,
    flagged: clean.flagged || trayResult.item.flagged,
    findingCount: clean.findingCount,
    receivedAt: nowIso,
    workstation,
    encrypted,
  };
  saveVaultStore(input.dataDir, [dropRecord, ...loadClientDropVault(input.dataDir).drops]);
  saveTokenStore(input.dataDir, tokenStore.tokens.map((t) => (t.tokenId === token.tokenId ? { ...t, usedCount: t.usedCount + 1 } : t)));
  return { drop: dropRecord, intakeItem: trayResult.item, auditEntry: trayResult.auditEntry };
}

/** Decrypts a stored client drop payload with fail-closed ACL enforcement and GCM authentication. */
export function decryptClientDropPayload(input: {
  readonly dataDir: string;
  readonly seat: FirmSeat;
  readonly dropId: string;
  readonly encryptionKey?: Buffer;
  readonly workstation?: string;
  readonly nowIso?: string;
}): { readonly drop: ClientDropVaultRecord; readonly plaintext: string } {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const workstation = input.workstation?.trim() || hostname();
  const drop = loadClientDropVault(input.dataDir).drops.find((d) => d.dropId === input.dropId);
  if (!drop) fail('NOT_FOUND', `Client drop not found: ${input.dropId}`);
  assertDropAcl(input.dataDir, input.seat, drop.clientId, { workstation, nowIso });
  const key = resolveDropEncryptionKey(input.dataDir, input.encryptionKey);
  try {
    return { drop, plaintext: decryptDropBytes(drop.encrypted, key).toString('utf8') };
  } finally {
    key.fill(0);
  }
}
