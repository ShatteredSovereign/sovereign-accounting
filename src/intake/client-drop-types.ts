/**
 * Shared types for Encrypted Client Document Drop tokens and AES-256-GCM vault records.
 */
import type { ClientAccessAuditEntry } from '../acl/index.ts';
import type { FirmSeat } from '../firm-server/types.ts';
import type { IntakeTrayItem } from './tray.ts';

/** Schema version for persisted hashed client drop tokens. */
export const CLIENT_DROP_TOKENS_SCHEMA = 'sovereign.client-drop-tokens.v1' as const;

/** Encrypted payload record stored at rest with AES-256-GCM. */
export interface EncryptedDropPayload {
  readonly algorithm: 'aes-256-gcm';
  readonly ivBase64: string;
  readonly authTagBase64: string;
  readonly ciphertextBase64: string;
  readonly aad: string;
  readonly plaintextSha256: string;
  readonly plaintextBytes: number;
}

/** Schema version for AES-256-GCM encrypted client drop vault store. */
export const CLIENT_DROP_VAULT_STORE_SCHEMA = 'sovereign.client-drop-vault.v1' as const;

/** Persisted client drop token metadata (stores SHA-256 hash only; never plaintext token). */
export interface ClientDropTokenRecord {
  readonly tokenId: string;
  readonly clientId: string;
  readonly label: string;
  readonly tokenHash: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly maxUses: number;
  readonly usedCount: number;
  readonly revoked: boolean;
  readonly revokedAt: string | null;
  readonly createdBySeatId: string;
  readonly workstation: string;
}

/** Persisted hashed drop token store. */
export interface ClientDropTokenStore {
  readonly schemaVersion: typeof CLIENT_DROP_TOKENS_SCHEMA;
  readonly tokens: readonly ClientDropTokenRecord[];
}

/** Persisted encrypted client document drop record. */
export interface ClientDropVaultRecord {
  readonly dropId: string;
  readonly tokenId: string;
  readonly clientId: string;
  readonly safeFilename: string;
  readonly mimeType: string;
  readonly sanitizedNote: string;
  readonly intakeItemId: string;
  readonly flagged: boolean;
  readonly findingCount: number;
  readonly receivedAt: string;
  readonly workstation: string;
  readonly encrypted: EncryptedDropPayload;
}

/** Persisted encrypted drop vault store. */
export interface ClientDropVaultStore {
  readonly schemaVersion: typeof CLIENT_DROP_VAULT_STORE_SCHEMA;
  readonly drops: readonly ClientDropVaultRecord[];
}

/** Input to issue a new time-limited client document drop token. */
export interface CreateClientDropTokenInput {
  readonly dataDir: string;
  readonly seat: FirmSeat;
  readonly clientId: string;
  readonly label?: string;
  readonly expiresInHours?: number;
  readonly maxUses?: number;
  readonly workstation?: string;
  readonly nowIso?: string;
}

/** Result returned when issuing a drop token (rawToken is shown once, never stored). */
export interface CreateClientDropTokenResult {
  readonly tokenRecord: ClientDropTokenRecord;
  readonly rawToken: string;
  readonly auditEntry: ClientAccessAuditEntry;
}

/** Input to submit a document using a client drop token. */
export interface SubmitClientDropInput {
  readonly dataDir: string;
  readonly rawToken: string;
  readonly filename: string;
  readonly mimeType?: string;
  readonly contentText?: string;
  readonly note?: string;
  readonly encryptionKey?: Buffer;
  readonly workstation?: string;
  readonly nowIso?: string;
}

/** Result returned after sanitizing, encrypting, and routing a client drop to the Intake Tray. */
export interface SubmitClientDropResult {
  readonly drop: ClientDropVaultRecord;
  readonly intakeItem: IntakeTrayItem;
  readonly auditEntry: ClientAccessAuditEntry;
}
