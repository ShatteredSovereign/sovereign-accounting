/**
 * Input & result interfaces for Busy-Season Deadlines and Portable E-Signature operations.
 */
import type { ClientAccessAuditEntry } from '../acl/index.ts';
import type { FirmSeat } from '../firm-server/types.ts';
import type {
  ClientReturnDeadline,
  EntityReturnType,
  EsignDocumentKind,
  EsignEnvelope,
  EsignSignerRole,
  ReturnWorkflowStatus,
} from './types.ts';

/** Input to create or update a client/tax-year busy-season deadline record. */
export interface UpsertClientDeadlineInput {
  readonly dataDir: string;
  readonly seat: FirmSeat;
  readonly clientId: string;
  readonly clientName?: string;
  readonly taxYear: number;
  readonly entityType: EntityReturnType;
  readonly stateCode?: string;
  readonly stateDueDate?: string | null;
  readonly workstation?: string;
  readonly nowIso?: string;
}

/** Input to update return workflow status and extension/filing references. */
export interface UpdateDeadlineStatusInput {
  readonly dataDir: string;
  readonly seat: FirmSeat;
  readonly deadlineId: string;
  readonly status: ReturnWorkflowStatus;
  readonly extensionFiledDate?: string | null;
  readonly extensionConfirmationRef?: string | null;
  readonly filedDate?: string | null;
  readonly workstation?: string;
  readonly nowIso?: string;
}

/** Input to add a requested item to a client's Missing Documents Queue. */
export interface AddMissingDocumentInput {
  readonly dataDir: string;
  readonly seat: FirmSeat;
  readonly deadlineId: string;
  readonly item: string;
  readonly requestedDate?: string;
  readonly notes?: string;
  readonly workstation?: string;
  readonly nowIso?: string;
}

/** Input to mark a missing document received or pending. */
export interface MarkMissingDocumentInput {
  readonly dataDir: string;
  readonly seat: FirmSeat;
  readonly deadlineId: string;
  readonly docId: string;
  readonly received: boolean;
  readonly receivedDate?: string | null;
  readonly notes?: string;
  readonly workstation?: string;
  readonly nowIso?: string;
}

/** Result returned by deadline mutations with the updated record and audit entry. */
export interface DeadlineMutationResult {
  readonly deadline: ClientReturnDeadline;
  readonly auditEntry: ClientAccessAuditEntry;
}

/** Portable Ed25519 keypair used to sign e-signature envelopes. */
export interface PortableEsignKeyPair {
  readonly keyId: string;
  readonly publicKeyPem: string;
  readonly privateKeyPem: string;
}

/** Input to create and cryptographically sign a Form 8879 or Engagement Letter packet. */
export interface SignEsignPacketInput {
  readonly dataDir: string;
  readonly seat: FirmSeat;
  readonly clientId: string;
  readonly taxYear: number;
  readonly documentKind: EsignDocumentKind;
  readonly documentTitle: string;
  readonly documentBody: string;
  readonly signerName: string;
  readonly signerRole: EsignSignerRole;
  readonly consentChecked: boolean;
  readonly consentStatement?: string;
  readonly signerIp?: string;
  readonly workstation?: string;
  readonly nowIso?: string;
  readonly keyPair?: PortableEsignKeyPair;
}

/** Result returned after signing and storing an e-signature envelope. */
export interface SignEsignPacketResult {
  readonly envelope: EsignEnvelope;
  readonly auditEntry: ClientAccessAuditEntry;
}
