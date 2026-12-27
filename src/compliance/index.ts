/**
 * Decoupled Terms of Use Clickwrap, Pre-Filing Attestation, and IRC § 7216 Guardrails.
 */
export {
  PRE_FILING_STATEMENT,
  createPreFilingAttestation,
  evaluateIrc7216Warning,
  verifyPreFilingAttestation,
  type CreateAttestationInput,
  type Irc7216WarningResult,
  type PreFilingAttestation,
} from './attestation.ts';
export {
  BUNDLED_TERMS_TEXT,
  TERMS_ENTITY,
  TERMS_VERSION,
  checkTermsStatus,
  computeTermsHash,
  recordTermsAcceptance,
  verifyTermsRecordIntegrity,
  type RecordTermsInput,
  type TermsAcceptanceRecord,
  type TermsCheckResult,
} from './terms.ts';

export {
  buildPaidCheckoutIntent,
  isLicenseBillingCycle,
  isLicenseScaleTier,
  type CheckoutAction,
  type CheckoutIntentInput,
  type CheckoutIntentResult,
  type CheckoutRejectReason,
  type LicenseBillingCycle,
  type LicenseScaleTier,
} from './license-checkout.ts';
export {
  activateLicenseKey,
  clearLicenseActivation,
  getActiveLicenseStatus,
  type ActiveLicenseStatus,
  type StoredLicenseActivation,
} from './license-store.ts';
export {
  EMBEDDED_LICENSE_PUBLIC_KEY,
  EMBEDDED_LICENSE_PUBLIC_KEY_SHA256,
  resolveLicensePublicKey,
  resolveRuntimeLicensePublicKey,
} from '../support/license-public-key.ts';
