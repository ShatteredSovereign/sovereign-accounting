/**
 * Hard fail-closed IRC §7216 Cloud-AI Archive Access Gate.
 *
 * - Local/offline providers (`local`, `ollama`) are allowed on mapped read-only client archives
 *   with zero cloud egress.
 * - Any cloud BYOK provider (`openai`, `anthropic`, `xai`, `google`, `openrouter`, or any
 *   unknown non-local provider) is blocked fail-closed unless:
 *   1. Firm onboarding acknowledged the IRC §7216 disclosure, AND
 *   2. That specific `clientUuid` has an active, non-revoked, non-expired §7216 written consent
 *      for that exact provider (and for `openrouter`, an explicit non-wildcard downstream provider).
 */
import { fail } from '../core/errors.ts';
import type {
  ArchiveAiAccessDecision,
  ArchiveAiAccessRequest,
  GrantSection7216ConsentInput,
  OnboardingState,
  RevokeSection7216ConsentInput,
  Section7216ConsentRecord,
} from './types.ts';

/** Providers guaranteed to run locally with zero cloud egress. */
export const LOCAL_AI_PROVIDERS: ReadonlySet<string> = new Set(['local', 'ollama']);

const WILDCARD_TOKENS: ReadonlySet<string> = new Set(['*', 'any', 'all', 'auto', 'wildcard']);

function normalizeToken(value: string | undefined): string {
  return (value ?? '').trim().toLowerCase();
}

function parseIsoTimestampMs(value: string | undefined): number | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return Number.NaN;
  return Date.parse(trimmed);
}

function isInvalidDownstream(value: string): boolean {
  return value.length === 0 || WILDCARD_TOKENS.has(value) || value.includes('*');
}

function deny(
  reasonCode: ArchiveAiAccessDecision['reasonCode'],
  reason: string,
  matchedConsent?: Section7216ConsentRecord,
): ArchiveAiAccessDecision {
  return {
    allowed: false,
    isLocalProvider: false,
    reasonCode,
    reason,
    ...(matchedConsent === undefined ? {} : { matchedConsent }),
  };
}

function matchesProviderScope(
  consent: Section7216ConsentRecord,
  provider: string,
  downstream: string,
): boolean {
  if (normalizeToken(consent.provider) !== provider) return false;
  if (provider !== 'openrouter') return true;
  const consentDownstream = normalizeToken(consent.downstreamProvider);
  if (isInvalidDownstream(consentDownstream)) return false;
  return consentDownstream === downstream;
}

function checkConsentRevocation(consent: Section7216ConsentRecord, nowMs: number): ArchiveAiAccessDecision | null {
  if (consent.revokedAt === undefined) return null;
  const revokedMs = parseIsoTimestampMs(consent.revokedAt);
  if (revokedMs === null || !Number.isFinite(revokedMs) || revokedMs <= nowMs) {
    return deny('CONSENT_REVOKED', 'IRC §7216 client consent has been revoked', consent);
  }
  return null;
}

function checkConsentExpiry(consent: Section7216ConsentRecord, nowMs: number): ArchiveAiAccessDecision | null {
  if (consent.expiresAt === undefined) return null;
  const expiresMs = parseIsoTimestampMs(consent.expiresAt);
  if (expiresMs === null || !Number.isFinite(expiresMs)) {
    return deny('CONSENT_MALFORMED', 'IRC §7216 consent has malformed expiresAt timestamp', consent);
  }
  return expiresMs <= nowMs ? deny('CONSENT_EXPIRED', 'IRC §7216 client consent has expired', consent) : null;
}

function evaluateMatchedConsent(
  consent: Section7216ConsentRecord,
  nowMs: number,
): ArchiveAiAccessDecision {
  const grantedMs = parseIsoTimestampMs(consent.grantedAt);
  if (grantedMs === null || !Number.isFinite(grantedMs)) {
    return deny('CONSENT_MALFORMED', 'IRC §7216 consent has malformed grantedAt timestamp', consent);
  }
  const revDecision = checkConsentRevocation(consent, nowMs);
  if (revDecision !== null) return revDecision;
  const expDecision = checkConsentExpiry(consent, nowMs);
  if (expDecision !== null) return expDecision;
  return {
    allowed: true,
    isLocalProvider: false,
    reasonCode: 'CLIENT_7216_CONSENT_ACTIVE',
    reason: 'Active IRC §7216 written consent verified for client and cloud AI provider',
    matchedConsent: consent,
  };
}

function evaluateCloudAccess(
  state: OnboardingState,
  clientUuid: string,
  provider: string,
  request: ArchiveAiAccessRequest,
): ArchiveAiAccessDecision {
  const nowMs = request.nowIso === undefined ? Date.now() : Date.parse(request.nowIso);
  if (!Number.isFinite(nowMs)) return deny('INVALID_TIMESTAMP', 'Evaluation timestamp nowIso is invalid');
  if (!state.section7216Acknowledged) {
    return deny('FIRM_7216_NOT_ACKNOWLEDGED', 'Blocked fail-closed: firm has not acknowledged the mandatory IRC §7216 cloud-AI disclosure');
  }
  const downstream = normalizeToken(request.downstreamProvider);
  if (provider === 'openrouter' && isInvalidDownstream(downstream)) {
    return deny('OPENROUTER_DOWNSTREAM_REQUIRED', 'Blocked fail-closed: OpenRouter requires an explicit, non-wildcard downstreamProvider');
  }
  const matching = [...state.consents]
    .reverse()
    .find((c) => c.clientUuid.trim() === clientUuid && matchesProviderScope(c, provider, downstream));
  if (matching === undefined) {
    return deny('NO_CLIENT_7216_CONSENT', `Blocked fail-closed: no IRC §7216 written consent for client "${clientUuid}" on provider "${provider}"`);
  }
  return evaluateMatchedConsent(matching, nowMs);
}

/**
 * Evaluates whether an AI provider may read, index, or query a client's mapped archive.
 * Fail-closed for all cloud/non-local providers.
 */
export function evaluateArchiveAiAccess(
  state: OnboardingState,
  request: ArchiveAiAccessRequest,
): ArchiveAiAccessDecision {
  const provider = normalizeToken(request.provider);
  if (provider.length === 0) return deny('INVALID_PROVIDER', 'AI provider name is required');
  const clientUuid = request.clientUuid.trim();
  if (clientUuid.length === 0) return deny('INVALID_CLIENT_UUID', 'clientUuid is required for archive AI access check');
  if (LOCAL_AI_PROVIDERS.has(provider)) {
    return {
      allowed: true,
      isLocalProvider: true,
      reasonCode: 'LOCAL_OFFLINE_ALLOWED',
      reason: `Local provider "${provider}" permitted on read-only archive with zero cloud egress`,
    };
  }
  return evaluateCloudAccess(state, clientUuid, provider, request);
}

function assertValidConsentInput(input: GrantSection7216ConsentInput): {
  clientUuid: string;
  provider: string;
  grantedBy: string;
  downstream: string;
  grantedAt: string;
} {
  const clientUuid = input.clientUuid.trim();
  const provider = normalizeToken(input.provider);
  const grantedBy = input.grantedBy.trim();
  if (clientUuid.length === 0 || provider.length === 0 || grantedBy.length === 0) {
    fail('INVALID_INPUT', 'clientUuid, provider, and grantedBy are required');
  }
  const downstream = normalizeToken(input.downstreamProvider);
  if (provider === 'openrouter' && isInvalidDownstream(downstream)) {
    fail('INVALID_INPUT', 'openrouter consent requires an explicit non-wildcard downstreamProvider');
  }
  const grantedAt = input.grantedAt ?? new Date().toISOString();
  if (!Number.isFinite(Date.parse(grantedAt))) fail('INVALID_INPUT', 'invalid grantedAt timestamp');
  if (input.expiresAt !== undefined && !Number.isFinite(Date.parse(input.expiresAt))) {
    fail('INVALID_INPUT', 'invalid expiresAt timestamp');
  }
  return { clientUuid, provider, grantedBy, downstream, grantedAt };
}

/** Validates and creates a new IRC §7216 consent record, returning updated consents array. */
export function appendSection7216Consent(
  existing: readonly Section7216ConsentRecord[],
  input: GrantSection7216ConsentInput,
): readonly Section7216ConsentRecord[] {
  const v = assertValidConsentInput(input);
  const label = input.clientLabel?.trim();
  const note = input.note?.trim();
  const record: Section7216ConsentRecord = {
    clientUuid: v.clientUuid,
    ...(label ? { clientLabel: label } : {}),
    provider: v.provider,
    ...(v.downstream.length > 0 ? { downstreamProvider: v.downstream } : {}),
    grantedBy: v.grantedBy,
    grantedAt: v.grantedAt,
    ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }),
    ...(note ? { note } : {}),
  };
  return [...existing, record];
}

function shouldRevokeRecord(
  c: Section7216ConsentRecord,
  clientUuid: string,
  provider: string,
  downstream: string,
): boolean {
  if (c.revokedAt !== undefined) return false;
  if (c.clientUuid.trim() !== clientUuid) return false;
  return matchesProviderScope(c, provider, downstream);
}

/** Revokes matching active IRC §7216 consent records for a client and provider. */
export function markSection7216ConsentRevoked(
  existing: readonly Section7216ConsentRecord[],
  input: RevokeSection7216ConsentInput,
): readonly Section7216ConsentRecord[] {
  const clientUuid = input.clientUuid.trim();
  const provider = normalizeToken(input.provider);
  const downstream = normalizeToken(input.downstreamProvider);
  const revokedAt = input.revokedAt ?? new Date().toISOString();
  if (!Number.isFinite(Date.parse(revokedAt))) fail('INVALID_INPUT', 'invalid revokedAt timestamp');
  let matchCount = 0;
  const updated = existing.map((c) => {
    if (!shouldRevokeRecord(c, clientUuid, provider, downstream)) return c;
    matchCount += 1;
    return { ...c, revokedAt };
  });
  if (matchCount === 0) {
    fail('NOT_FOUND', `no active §7216 consent found for client "${clientUuid}" on provider "${provider}"`);
  }
  return updated;
}
