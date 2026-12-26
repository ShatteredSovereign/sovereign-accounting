/** Public entry point for Guided Onboarding, Legacy Archive Mapping, and IRC §7216 Gate. */
export {
  ONBOARDING_STATE_SCHEMA,
  type BusinessPresetId,
  type BusinessPresetConfig,
  type ArchiveMappingConfig,
  type Section7216ConsentRecord,
  type OnboardingState,
  type InitOnboardingInput,
  type GrantSection7216ConsentInput,
  type RevokeSection7216ConsentInput,
  type ArchiveAiAccessRequest,
  type ArchiveAiAccessReasonCode,
  type ArchiveAiAccessDecision,
} from './types.ts';
export {
  listBusinessPresets,
  isValidBusinessPreset,
  getBusinessPreset,
} from './presets.ts';
export {
  LOCAL_AI_PROVIDERS,
  evaluateArchiveAiAccess,
  appendSection7216Consent,
  markSection7216ConsentRevoked,
} from './archive-gate.ts';
export {
  scanAndMapLegacyArchive,
  type ScanLegacyArchiveOptions,
} from './archive-map.ts';
export {
  onboardingStatePath,
  loadOnboardingState,
  saveOnboardingState,
  initOnboarding,
  acknowledgeSection7216,
  mapLegacyArchiveInOnboarding,
  recordClient7216Consent,
  revokeClient7216Consent,
} from './store.ts';
