/**
 * Shared types for Busy-Season Deadline/Extension Tracker, Missing Documents Queue,
 * and Portable Cryptographic E-Signature (Form 8879 & Engagement Letters).
 */

/** Schema version for persisted busy-season deadline state. */
export const PRACTICE_DEADLINES_SCHEMA = 'sovereign.practice-deadlines.v1' as const;

/** Schema version for one portable cryptographic e-signature envelope. */
export const ESIGN_ENVELOPE_SCHEMA = 'sovereign.esign-envelope.v1' as const;

/** Schema version for persisted e-signature envelope store. */
export const ESIGN_STORE_SCHEMA = 'sovereign.esign-store.v1' as const;

/** Supported US federal tax return entity types. */
export type EntityReturnType = 'form_1040' | 'form_1120' | 'form_1120s' | 'form_1065';

/** Statutory IRS extension form mapped from entity return type. */
export type ExtensionFormType = 'form_4868' | 'form_7004';

/** CPA firm busy-season workflow status for a client return. */
export type ReturnWorkflowStatus =
  | 'not-started'
  | 'awaiting-docs'
  | 'in-prep'
  | 'partner-review'
  | 'extended'
  | 'filed';

/** One requested document tracked in a client's Missing Documents Queue. */
export interface MissingDocumentItem {
  readonly docId: string;
  readonly item: string;
  readonly requestedDate: string;
  readonly received: boolean;
  readonly receivedDate: string | null;
  readonly notes: string;
}

/** One client/tax-year busy-season deadline and extension record. */
export interface ClientReturnDeadline {
  readonly deadlineId: string;
  readonly clientId: string;
  readonly clientName: string;
  readonly taxYear: number;
  readonly entityType: EntityReturnType;
  readonly extensionForm: ExtensionFormType;
  readonly federalDueDate: string;
  readonly extendedDueDate: string;
  readonly stateCode: string;
  readonly stateDueDate: string | null;
  readonly status: ReturnWorkflowStatus;
  readonly extensionFiledDate: string | null;
  readonly extensionConfirmationRef: string | null;
  readonly filedDate: string | null;
  readonly missingDocs: readonly MissingDocumentItem[];
  readonly updatedAt: string;
  readonly updatedBySeatId: string;
  readonly workstation: string;
}

/** Persisted busy-season deadlines state on disk. */
export interface PracticeDeadlinesState {
  readonly schemaVersion: typeof PRACTICE_DEADLINES_SCHEMA;
  readonly items: readonly ClientReturnDeadline[];
}

/** Supported portable e-signature document categories. */
export type EsignDocumentKind = 'form_8879' | 'engagement_letter';

/** Role of the human signer executing the attestation. */
export type EsignSignerRole = 'taxpayer' | 'spouse' | 'partner' | 'officer';

/** Canonical document packet hashed and signed inside an e-signature envelope. */
export interface EsignDocumentPacket {
  readonly clientId: string;
  readonly taxYear: number;
  readonly documentKind: EsignDocumentKind;
  readonly documentTitle: string;
  readonly documentBody: string;
}

/** Signer attestation bound cryptographically inside the e-signature envelope. */
export interface EsignAttestation {
  readonly signerName: string;
  readonly signerRole: EsignSignerRole;
  readonly signedAtUtc: string;
  readonly signerIp: string;
  readonly workstation: string;
  readonly consentChecked: true;
  readonly consentStatement: string;
}

/** Self-contained portable Ed25519 e-signature envelope (zero SaaS lock-in, zero DPAPI). */
export interface EsignEnvelope {
  readonly schemaVersion: typeof ESIGN_ENVELOPE_SCHEMA;
  readonly envelopeId: string;
  readonly packet: EsignDocumentPacket;
  readonly contentSha256: string;
  readonly attestation: EsignAttestation;
  readonly keyId: string;
  readonly publicKeyPem: string;
  readonly signatureBase64: string;
  readonly issuedBySeatId: string;
}

/** Deterministic verification result for an e-signature envelope. */
export interface EsignVerifyResult {
  readonly ok: boolean;
  readonly reasons: readonly string[];
  readonly envelopeId: string;
  readonly contentSha256: string;
  readonly keyId: string;
}

/** Persisted e-signature envelope store on disk. */
export interface EsignStoreState {
  readonly schemaVersion: typeof ESIGN_STORE_SCHEMA;
  readonly envelopes: readonly EsignEnvelope[];
}
