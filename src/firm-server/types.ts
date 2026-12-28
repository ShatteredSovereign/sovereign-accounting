/**
 * Self-Hosted Firm Server, Local Login, Per-Seat / Per-Client / Per-Module RBAC & Audit Log types.
 */
import type { ModuleId } from '../modules/types.ts';

/** Operating mode: Personal & Solo Business run with zero login; Firm Server enables multi-seat RBAC. */
export type WorkspaceMode = 'personal' | 'solo-business' | 'firm-server';

/** Built-in CPA / accounting firm roles. */
export type FirmRole = 'partner' | 'manager' | 'preparer' | 'reviewer' | 'bookkeeper' | 'read-only';

/** Fine-grained firm permissions enforced per role. */
export type FirmPermission =
  | 'books:read'
  | 'books:write'
  | 'entries:approve'
  | 'period:lock'
  | 'return:prepare'
  | 'return:approve'
  | 'users:manage'
  | 'audit:read'
  | 'exports:run'
  | 'ingestion:run';

/** Salted SHA-256 digest of a single-use printed recovery code. */
export interface RecoveryCodeDigest {
  readonly salt: string;
  readonly hash: string;
  readonly used: boolean;
}

/** Stored firm seat with salted scrypt password hash (never plaintext). */
export interface FirmSeat {
  readonly seatId: string;
  readonly username: string;
  readonly displayName: string;
  readonly role: FirmRole;
  readonly passwordSalt: string;
  readonly passwordHash: string;
  readonly allowedClientIds: readonly string[] | '*';
  readonly allowedModules: readonly ModuleId[] | '*';
  readonly active: boolean;
  readonly createdAt: string;
  readonly totpEnabled?: boolean | undefined;
  readonly totpSecret?: string | undefined;
  readonly totpLastStep?: number | null | undefined;
  readonly totpPendingSecret?: string | undefined;
  readonly recoveryDigests?: readonly RecoveryCodeDigest[] | undefined;
}

/** Public-safe seat view with password hash and salt stripped. */
export interface PublicFirmSeat {
  readonly seatId: string;
  readonly username: string;
  readonly displayName: string;
  readonly role: FirmRole;
  readonly allowedClientIds: readonly string[] | '*';
  readonly allowedModules: readonly ModuleId[] | '*';
  readonly active: boolean;
  readonly createdAt: string;
  readonly totpEnabled: boolean;
}

/** Local session record stored by SHA-256 token hash only. */
export interface FirmSessionRecord {
  readonly tokenHash: string;
  readonly seatId: string;
  readonly username: string;
  readonly displayName: string;
  readonly role: FirmRole;
  readonly createdAt: string;
  readonly expiresAt: string;
}

/** Prepared close or tax return tracked for segregation-of-duties enforcement. */
export interface PreparedWorkItem {
  readonly workId: string;
  readonly kind: 'period-lock' | 'tax-return';
  readonly clientId: string;
  readonly preparerSeatId: string;
  readonly preparedAt: string;
  readonly approvedBySeatId: string | null;
  readonly approvedAt: string | null;
}

/** Append-only SHA-256 hash-chained audit entry. */
export interface FirmAuditEntry {
  readonly seq: number;
  readonly timestamp: string;
  readonly actorSeatId: string;
  readonly actorUsername: string;
  readonly action: string;
  readonly targetType: string;
  readonly targetId: string;
  readonly details: Readonly<Record<string, string>>;
  readonly prevHash: string;
  readonly hash: string;
}

/** Persisted firm server configuration and seat directory. */
export interface FirmServerState {
  readonly schemaVersion: '1.0.0';
  readonly mode: WorkspaceMode;
  readonly authRequired: boolean;
  readonly firmName: string;
  readonly upgradedAt: string | null;
  readonly seats: readonly FirmSeat[];
  readonly sessions: readonly FirmSessionRecord[];
  readonly workItems: readonly PreparedWorkItem[];
}
