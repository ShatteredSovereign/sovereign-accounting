/** Public entry point for Client-Level ACLs, Inline Owner Permissions, and Snooping Audit. */
export {
  ACL_SCHEMA_VERSION,
  ACL_AUDIT_GENESIS,
  type ClientAccessTier,
  type AccessGrantScope,
  type ClientAccessAction,
  type ClientAclPolicy,
  type TemporaryAccessGrant,
  type AccessRequestRecord,
  type ClientAccessAuditEntry,
  type SnoopingAlertKind,
  type SnoopingAlert,
  type ClientAclState,
  type ClientAccessDecision,
} from './types.ts';
export {
  isClientAccessTier,
  isAccessGrantScope,
  computeGrantExpiry,
  findClientPolicy,
  findActiveGrant,
  canSeatViewClient,
  filterClientsForSeat,
} from './policy.ts';
export {
  readClientAccessAudit,
  appendClientAccessAudit,
  verifyClientAccessAuditChain,
  detectSnoopingAlerts,
  type AppendClientAuditInput,
  type SnoopingDetectorOptions,
  type ClientAuditChainResult,
} from './audit.ts';
export {
  createEmptyClientAclState,
  loadClientAclState,
  saveClientAclState,
  setClientAclPolicy,
  createAccessRequest,
  decideAccessRequest,
  revokeAccessGrant,
  type SetClientAclInput,
  type CreateAccessRequestInput,
  type DecideAccessRequestInput,
  type RevokeAccessGrantInput,
} from './store.ts';
