/**
 * Guided Onboarding, Read-Only Legacy Archive Awareness, and Fail-Closed IRC §7216
 * Cloud-AI Archive Consent Gate types.
 *
 * State is stored in plain JSON at `<dataDir>/onboarding.json` — zero DPAPI, zero registry.
 */
import type { AmbiguousArchiveFolder, MatchedArchiveFolder } from '../client-graph/types.ts';

/** Schema identifier for persisted onboarding and §7216 consent state. */
export const ONBOARDING_STATE_SCHEMA = 'sovereign.onboarding.v1' as const;

/** Supported business-type onboarding presets. */
export type BusinessPresetId =
  | 'cpa_firm'
  | 'bookkeeping_firm'
  | 'construction_job_costing'
  | 'small_business';

/** Configuration metadata for a business-type preset. */
export interface BusinessPresetConfig {
  readonly id: BusinessPresetId;
  readonly label: string;
  readonly description: string;
  readonly entityLabel: string;
  readonly recommendedModules: readonly string[];
  readonly requires7216Disclosure: boolean;
  readonly defaultViewDensity: 'guided' | 'standard' | 'cpa';
}

/** Read-only legacy archive folder mapping snapshot. */
export interface ArchiveMappingConfig {
  readonly archiveRootDir: string;
  readonly customPattern?: string;
  readonly readOnly: true;
  readonly mappedAt: string;
  readonly matchedFolders: readonly MatchedArchiveFolder[];
  readonly ambiguousFolders: readonly AmbiguousArchiveFolder[];
  readonly unmatchedFolders: readonly string[];
  readonly skippedSymlinks: readonly string[];
}

/** Per-client written IRC §7216 consent record authorizing a specific cloud AI provider. */
export interface Section7216ConsentRecord {
  readonly clientUuid: string;
  readonly clientLabel?: string;
  readonly provider: string;
  readonly downstreamProvider?: string;
  readonly grantedBy: string;
  readonly grantedAt: string;
  readonly expiresAt?: string;
  readonly revokedAt?: string;
  readonly note?: string;
}

/** Persisted onboarding and IRC §7216 consent state at `<dataDir>/onboarding.json`. */
export interface OnboardingState {
  readonly schema: typeof ONBOARDING_STATE_SCHEMA;
  readonly presetId: BusinessPresetId;
  readonly dataDir: string;
  readonly backupDir?: string;
  readonly signingKeyId?: string;
  readonly signingKeySkipped: boolean;
  readonly archiveMapping?: ArchiveMappingConfig;
  readonly section7216Acknowledged: boolean;
  readonly section7216AcknowledgedBy?: string;
  readonly section7216AcknowledgedAt?: string;
  readonly consents: readonly Section7216ConsentRecord[];
  readonly completedSteps: readonly number[];
  readonly updatedAt: string;
}

/** Input for initializing or updating onboarding preferences. */
export interface InitOnboardingInput {
  readonly presetId: BusinessPresetId;
  readonly backupDir?: string;
  readonly signingKeyId?: string;
  readonly signingKeySkipped?: boolean;
  readonly acknowledge7216?: boolean;
  readonly acknowledgedBy?: string;
  readonly nowIso?: string;
}

/** Input for granting per-client IRC §7216 cloud AI consent. */
export interface GrantSection7216ConsentInput {
  readonly clientUuid: string;
  readonly clientLabel?: string;
  readonly provider: string;
  readonly downstreamProvider?: string;
  readonly grantedBy: string;
  readonly grantedAt?: string;
  readonly expiresAt?: string;
  readonly note?: string;
}

/** Input for revoking an existing per-client IRC §7216 cloud AI consent. */
export interface RevokeSection7216ConsentInput {
  readonly clientUuid: string;
  readonly provider: string;
  readonly downstreamProvider?: string;
  readonly revokedAt?: string;
}

/** Request evaluated by the fail-closed IRC §7216 cloud-AI archive gate. */
export interface ArchiveAiAccessRequest {
  readonly clientUuid: string;
  readonly provider: string;
  readonly downstreamProvider?: string;
  readonly nowIso?: string;
}

/** Machine-readable reason codes returned by `evaluateArchiveAiAccess`. */
export type ArchiveAiAccessReasonCode =
  | 'LOCAL_OFFLINE_ALLOWED'
  | 'CLIENT_7216_CONSENT_ACTIVE'
  | 'INVALID_PROVIDER'
  | 'INVALID_CLIENT_UUID'
  | 'INVALID_TIMESTAMP'
  | 'FIRM_7216_NOT_ACKNOWLEDGED'
  | 'OPENROUTER_DOWNSTREAM_REQUIRED'
  | 'NO_CLIENT_7216_CONSENT'
  | 'CONSENT_REVOKED'
  | 'CONSENT_EXPIRED'
  | 'CONSENT_MALFORMED';

/** Decision returned by `evaluateArchiveAiAccess`. */
export interface ArchiveAiAccessDecision {
  readonly allowed: boolean;
  readonly isLocalProvider: boolean;
  readonly reasonCode: ArchiveAiAccessReasonCode;
  readonly reason: string;
  readonly matchedConsent?: Section7216ConsentRecord;
}
