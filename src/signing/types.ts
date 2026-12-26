/**
 * Module-agnostic Portable Ed25519 Preparer Cryptographic Sign-Off types.
 * Shared schema between sovereign-accounting (full-charge bookkeeping) and sovereign-tax-prep:
 * - Zero machine-bound DPAPI/TPM encryption on ledger or client data.
 * - Private keys are stored in portable scrypt + AES-256-GCM JSON keyfiles (sovereign.preparer-key.v1).
 * - Public keys live in the hash-chained sign-off ledger so historical approvals verify forever
 *   even after key rotation, revocation, or dead-PC replacement.
 */

/** Schema identifier for portable encrypted preparer keyfiles. */
export const SIGNING_KEYFILE_SCHEMA = 'sovereign.preparer-key.v1' as const;

/** Schema identifier for individual sign-off records. */
export const SIGNING_RECORD_SCHEMA = 'sovereign.signoff-record.v1' as const;

/** Schema identifier for sign-off ledger manifests. */
export const SIGNING_LEDGER_SCHEMA = 'sovereign.signoff-ledger.v1' as const;

/** Genesis previous-hash for the first record in a sign-off chain. */
export const SIGNING_LEDGER_GENESIS = '0'.repeat(64);

/** Supported high-stakes bookkeeping and tax approval milestones. */
export type MilestoneType =
  | 'bank_reconciliation'
  | 'journal_batch_approval'
  | 'period_close'
  | 'financial_statement_approval'
  | 'payroll_release'
  | 'return_signoff'
  | 'efile_release';

/** Canonical set of valid milestone types for runtime validation. */
export const VALID_MILESTONE_TYPES: ReadonlySet<string> = new Set<MilestoneType>([
  'bank_reconciliation',
  'journal_batch_approval',
  'period_close',
  'financial_statement_approval',
  'payroll_release',
  'return_signoff',
  'efile_release',
]);

/** Scrypt KDF parameters persisted with the portable keyfile. */
export interface KeyfileKdfParams {
  readonly name: 'scrypt';
  readonly saltBase64: string;
  readonly N: number;
  readonly r: number;
  readonly p: number;
  readonly keyLen: number;
}

/** AES-256-GCM cipher envelope persisted with the portable keyfile. */
export interface KeyfileCipherParams {
  readonly name: 'aes-256-gcm';
  readonly ivBase64: string;
  readonly authTagBase64: string;
  readonly ciphertextBase64: string;
}

/** Portable encrypted Ed25519 preparer keyfile (never contains plaintext private key). */
export interface PreparerKeyfile {
  readonly schema: typeof SIGNING_KEYFILE_SCHEMA;
  readonly keyId: string;
  readonly preparerId: string;
  readonly preparerName: string;
  readonly ptinLast4?: string;
  readonly algorithm: 'ed25519';
  readonly publicKeyPem: string;
  readonly createdAt: string;
  readonly rotatedFromKeyId?: string;
  readonly kdf: KeyfileKdfParams;
  readonly cipher: KeyfileCipherParams;
}

/** Public (non-secret) metadata for a preparer signing key. */
export interface PreparerKeySummary {
  readonly keyId: string;
  readonly preparerId: string;
  readonly preparerName: string;
  readonly ptinLast4?: string;
  readonly publicKeyPem: string;
  readonly createdAt: string;
  readonly rotatedFromKeyId?: string;
}

/** Input for generating a new portable preparer keyfile. */
export interface GeneratePreparerKeyInput {
  readonly preparerId: string;
  readonly preparerName: string;
  readonly passphrase: string;
  readonly ptinOrLast4?: string;
  readonly createdAt?: string;
  readonly rotatedFromKeyId?: string;
}

/** Input for rotating a preparer key (supports both verified rotation and dead-PC replacement). */
export interface RotatePreparerKeyInput {
  readonly previousKeyId: string;
  readonly preparerId: string;
  readonly preparerName: string;
  readonly newPassphrase: string;
  readonly ptinOrLast4?: string;
  readonly createdAt?: string;
  readonly previousKeyfile?: PreparerKeyfile;
  readonly previousPassphrase?: string;
}

/** Public key entry stored inside the sign-off ledger for permanent historical verification. */
export interface KeyRegistryEntry {
  readonly keyId: string;
  readonly preparerId: string;
  readonly preparerName: string;
  readonly ptinLast4?: string;
  readonly publicKeyPem: string;
  readonly registeredAt: string;
  readonly rotatedFromKeyId?: string;
  readonly revokedAt?: string;
  readonly revocationReason?: string;
}

/** Unsigned body of a sign-off record covered by the Ed25519 signature. */
export interface SignOffPayload {
  readonly schema: typeof SIGNING_RECORD_SCHEMA;
  readonly recordId: string;
  readonly prevHash: string;
  readonly milestoneType: MilestoneType;
  readonly targetSha256: string;
  readonly preparerId: string;
  readonly preparerName: string;
  readonly ptinLast4?: string;
  readonly clientUuid?: string;
  readonly clientNumber?: string;
  readonly period?: string;
  readonly note?: string;
  readonly publicKeyPem: string;
  readonly keyId: string;
  readonly signedAt: string;
}

/** Immutable hash-chained and Ed25519-signed milestone approval record. */
export interface SignOffRecord extends SignOffPayload {
  readonly signatureBase64: string;
  readonly recordHash: string;
}

/** Append-only sign-off ledger manifest containing public keys and chained records. */
export interface SignOffLedger {
  readonly schema: typeof SIGNING_LEDGER_SCHEMA;
  readonly keys: readonly KeyRegistryEntry[];
  readonly records: readonly SignOffRecord[];
}

/** Input for appending a new cryptographic sign-off record to a ledger. */
export interface AppendSignOffInput {
  readonly keyfile: PreparerKeyfile;
  readonly passphrase: string;
  readonly milestoneType: MilestoneType;
  readonly targetSha256: string;
  readonly signedAt?: string;
  readonly recordId?: string;
  readonly clientUuid?: string;
  readonly clientNumber?: string;
  readonly period?: string;
  readonly note?: string;
  readonly autoRegisterKey?: boolean;
}

/** Structured verification issue codes for sign-off chain verification. */
export type SignOffIssueCode =
  | 'INVALID_SCHEMA'
  | 'DUPLICATE_KEY_ID'
  | 'KEY_ID_MISMATCH'
  | 'BROKEN_HASH_LINK'
  | 'RECORD_HASH_MISMATCH'
  | 'UNKNOWN_KEY'
  | 'PUBLIC_KEY_MISMATCH'
  | 'PREPARER_MISMATCH'
  | 'KEY_REVOKED_BEFORE_SIGNOFF'
  | 'INVALID_TIMESTAMP'
  | 'INVALID_SIGNATURE'
  | 'INVALID_MILESTONE'
  | 'INVALID_TARGET_HASH';

/** Single issue reported by sign-off verification. */
export interface SignOffVerificationIssue {
  readonly code: SignOffIssueCode;
  readonly message: string;
  readonly recordId?: string;
  readonly index?: number;
}

/** Result of verifying an entire sign-off ledger hash chain and all signatures. */
export interface SignOffChainVerification {
  readonly valid: boolean;
  readonly recordCount: number;
  readonly keyCount: number;
  readonly issues: readonly SignOffVerificationIssue[];
}

/** Result of verifying that a specific milestone and target hash has a valid sign-off. */
export interface MilestoneVerificationResult {
  readonly verified: boolean;
  readonly chainValid: boolean;
  readonly matchingRecord?: SignOffRecord;
  readonly issues: readonly SignOffVerificationIssue[];
}
