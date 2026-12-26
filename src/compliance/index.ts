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
