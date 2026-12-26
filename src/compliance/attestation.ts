/**
 * Pre-Export / Pre-Filing Verification Attestation & IRC § 7216 Cloud BYOK Warning Guardrail.
 */
import { createHash } from 'node:crypto';
import { fail } from '../core/errors.ts';
import { TERMS_VERSION, computeTermsHash } from './terms.ts';

/** Standard statement stamped into exported manifests upon user/CPA verification. */
export const PRE_FILING_STATEMENT =
  'I have reviewed and verified the figures, classifications, and schedules in this export and accept sole responsibility before any filing or client delivery.';

/** Tamper-evident pre-export / pre-filing attestation stamped into manifests. */
export interface PreFilingAttestation {
  readonly schemaVersion: '1.0.0';
  readonly verifiedBy: string;
  readonly role: string;
  readonly exportFormat: string;
  readonly attestedAt: string;
  readonly termsVersion: string;
  readonly termsHash: string;
  readonly statement: string;
  readonly attestationHash: string;
}

/** Input required to stamp a pre-export / pre-filing attestation. */
export interface CreateAttestationInput {
  readonly verifiedBy: string;
  readonly role: string;
  readonly exportFormat: string;
  readonly acknowledged: boolean;
}

/** Result of evaluating IRC § 7216 disclosure risk for an AI endpoint configuration. */
export interface Irc7216WarningResult {
  readonly requiresWarning: boolean;
  readonly severity: 'none' | 'high';
  readonly statutoryRef: 'IRC § 7216 / 26 CFR § 301.7216-1';
  readonly message: string;
}

function hashAttestation(base: Omit<PreFilingAttestation, 'attestationHash'>): string {
  const payload = [
    base.schemaVersion,
    base.verifiedBy,
    base.role,
    base.exportFormat,
    base.attestedAt,
    base.termsVersion,
    base.termsHash,
    base.statement,
  ].join('|');
  return createHash('sha256').update(payload, 'utf8').digest('hex');
}

/** Creates a SHA-256-sealed pre-export / pre-filing attestation record. */
export function createPreFilingAttestation(input: CreateAttestationInput): PreFilingAttestation {
  if (!input.acknowledged) {
    fail('NOT_ALLOWED', 'Explicit pre-export verification checkbox must be checked before exporting');
  }
  const verifiedBy = input.verifiedBy.trim();
  if (verifiedBy.length === 0) {
    fail('INVALID_INPUT', 'Verifier name is required for pre-export attestation');
  }
  const base: Omit<PreFilingAttestation, 'attestationHash'> = {
    schemaVersion: '1.0.0',
    verifiedBy,
    role: input.role.trim() || 'owner',
    exportFormat: input.exportFormat.trim() || 'unknown',
    attestedAt: new Date().toISOString(),
    termsVersion: TERMS_VERSION,
    termsHash: computeTermsHash(),
    statement: PRE_FILING_STATEMENT,
  };
  return { ...base, attestationHash: hashAttestation(base) };
}

/** Verifies the SHA-256 seal on a stamped pre-export attestation. */
export function verifyPreFilingAttestation(attestation: PreFilingAttestation): boolean {
  const expected = hashAttestation({
    schemaVersion: attestation.schemaVersion,
    verifiedBy: attestation.verifiedBy,
    role: attestation.role,
    exportFormat: attestation.exportFormat,
    attestedAt: attestation.attestedAt,
    termsVersion: attestation.termsVersion,
    termsHash: attestation.termsHash,
    statement: attestation.statement,
  });
  return attestation.attestationHash === expected;
}

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function isLoopbackUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    // intentional-fallback: unparseable URL is treated as non-loopback (fail-closed toward warning)
    return false;
  }
}

/**
 * Evaluates whether configuring a given AI provider + endpoint triggers an IRC § 7216 warning.
 * Deterministic mode and local loopback Ollama never transmit taxpayer data off-device.
 */
export function evaluateIrc7216Warning(provider: string, endpointUrl: string): Irc7216WarningResult {
  const statutoryRef = 'IRC § 7216 / 26 CFR § 301.7216-1' as const;
  if (provider === 'deterministic' || endpointUrl.trim().length === 0) {
    return {
      requiresWarning: false,
      severity: 'none',
      statutoryRef,
      message: 'Local deterministic mode — zero taxpayer data leaves this device.',
    };
  }
  if (provider === 'ollama' && isLoopbackUrl(endpointUrl)) {
    return {
      requiresWarning: false,
      severity: 'none',
      statutoryRef,
      message: 'Local loopback GPU/Ollama endpoint — zero taxpayer data leaves this device.',
    };
  }
  return {
    requiresWarning: true,
    severity: 'high',
    statutoryRef,
    message:
      'IRC § 7216 WARNING: Sending tax return information to a third-party cloud BYOK AI endpoint may constitute an unauthorized disclosure under IRC § 7216 / § 6713 unless you hold explicit written taxpayer consent (26 CFR § 301.7216-3) or strip all taxpayer PII first. Use Deterministic or local 127.0.0.1 Ollama for zero-disclosure operation.',
  };
}
