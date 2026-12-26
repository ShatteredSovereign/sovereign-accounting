/**
 * Self-Hosted Firm Server, Local Login, RBAC, Segregation of Duties & Audit Log barrel export.
 */
export { appendFirmAudit, readFirmAuditEntries, verifyFirmAuditChain, type AppendAuditInput } from './audit.ts';
export { generateSessionToken, hashPassword, hashSessionToken, verifyPassword, type PasswordDigest } from './auth.ts';
export {
  assertSegregationOfDuties,
  canSeatAccess,
  getRolePermissions,
  isFirmRole,
  type SeatAccessCheck,
  type SeatAccessDecision,
} from './rbac.ts';
export {
  addFirmSeat,
  approvePreparedWork,
  loadFirmServerState,
  loginFirmSeat,
  logoutFirmSession,
  recordPreparedWork,
  toPublicSeat,
  upgradeToFirmServer,
  verifyFirmSession,
  type AddFirmSeatInput,
  type UpgradeFirmServerInput,
} from './store.ts';
export type {
  FirmAuditEntry,
  FirmPermission,
  FirmRole,
  FirmSeat,
  FirmServerState,
  FirmSessionRecord,
  PreparedWorkItem,
  PublicFirmSeat,
  WorkspaceMode,
} from './types.ts';
