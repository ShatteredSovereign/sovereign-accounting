/**
 * Self-Hosted Firm Server, Local Login, RBAC, Segregation of Duties & Audit Log barrel export.
 */
export { appendFirmAudit, readFirmAuditEntries, verifyFirmAuditChain, type AppendAuditInput } from './audit.ts';
export { generateSessionToken, hashPassword, hashSessionToken, verifyPassword, type PasswordDigest } from './auth.ts';
export {
  applyLoginSecondFactor,
  beginTotpEnrollment,
  confirmTotpEnrollment,
  type LoginSecondFactor,
  type SecondFactorDecision,
  type TotpEnrollmentOffer,
} from './mfa.ts';
export { loadFirmServerState, saveFirmServerState, toPublicSeat } from './persist.ts';
export {
  consumeRecoveryCode,
  generateRecoveryCodes,
  hashRecoveryCode,
  normalizeRecoveryCode,
  partnerResetSeat,
  type ConsumeRecoveryResult,
  type IssuedRecoveryCodes,
  type PartnerResetInput,
  type PartnerResetResult,
} from './recovery.ts';
export {
  assertSegregationOfDuties,
  canSeatAccess,
  getRolePermissions,
  isFirmRole,
  type SeatAccessCheck,
  type SeatAccessDecision,
} from './rbac.ts';
export {
  loginFirmSeat,
  logoutFirmSession,
  verifyFirmSession,
} from './session.ts';
export {
  addFirmSeat,
  approvePreparedWork,
  recordPreparedWork,
  upgradeToFirmServer,
  type AddFirmSeatInput,
  type UpgradeFirmServerInput,
} from './store.ts';
export { buildOtpauthUri, decodeBase32, encodeBase32, generateTotpSecret, totpAt, verifyTotp, type TotpVerifyInput, type TotpVerifyResult } from './totp.ts';
export type {
  FirmAuditEntry,
  FirmPermission,
  FirmRole,
  FirmSeat,
  FirmServerState,
  FirmSessionRecord,
  PreparedWorkItem,
  PublicFirmSeat,
  RecoveryCodeDigest,
  WorkspaceMode,
} from './types.ts';
