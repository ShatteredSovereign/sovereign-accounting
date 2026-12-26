/**
 * User-initiated Paid License / EULA / B2B Indemnity Checkout Handoff.
 * Enforces a fail-closed local EULA & B2B/CPA Indemnity acceptance gate before
 * constructing a deterministic, zero-PII checkout URL to infinitesystems.org.
 * Zero background network requests, zero telemetry, and perpetual offline fallback.
 */
import { INFINITE_SYSTEMS_ORIGIN, PERPETUAL_FALLBACK_NOTICE } from '../support/billing-links.ts';
import { checkTermsStatus } from './terms.ts';

/** Canonical Scale tiers offered for Sovereign Suite paid licenses. */
export type LicenseScaleTier = 'personal' | 'business' | 'practice' | 'firm';

/** Billing cadence for paid updates/packages (all paid licenses include perpetual fallback). */
export type LicenseBillingCycle = 'upfront' | 'annual' | 'monthly';

/** Supported user-initiated checkout actions on infinitesystems.org/account. */
export type CheckoutAction = 'checkout' | 'upgrade';

/** Input for building a zero-PII paid checkout handoff URL. */
export interface CheckoutIntentInput {
  readonly appSlug: string;
  readonly scale: LicenseScaleTier;
  readonly billingCycle: LicenseBillingCycle;
  readonly action?: CheckoutAction;
  readonly modules?: readonly string[];
}

/** Fail-closed reason codes when checkout handoff cannot proceed. */
export type CheckoutRejectReason =
  | 'EULA_ACCEPTANCE_REQUIRED'
  | 'EULA_REACCEPTANCE_REQUIRED'
  | 'INVALID_INPUT';

/** Result of evaluating the EULA/indemnity gate and building a paid checkout handoff. */
export type CheckoutIntentResult =
  | {
      readonly ok: true;
      readonly checkoutUrl: string;
      readonly action: CheckoutAction;
      readonly appSlug: string;
      readonly scale: LicenseScaleTier;
      readonly billingCycle: LicenseBillingCycle;
      readonly modules: readonly string[];
      readonly eulaVersion: string;
      readonly eulaHash: string;
      readonly perpetualFallbackNotice: string;
      readonly telemetrySent: false;
    }
  | {
      readonly ok: false;
      readonly reason: CheckoutRejectReason;
      readonly error: string;
    };

const VALID_SCALES: ReadonlySet<string> = new Set(['personal', 'business', 'practice', 'firm']);
const VALID_CYCLES: ReadonlySet<string> = new Set(['upfront', 'annual', 'monthly']);
const VALID_ACTIONS: ReadonlySet<string> = new Set(['checkout', 'upgrade']);
const VALID_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const VALID_MODULES: ReadonlySet<string> = new Set([
  'accounting',
  'tax-prep',
  'payroll',
  'fixed-assets',
  'time-billing',
  'eforms',
  'tax-research',
  'workpapers',
  'tax-export',
  'model-router',
]);

/** Type guard for LicenseScaleTier. */
export function isLicenseScaleTier(value: string): value is LicenseScaleTier {
  return typeof value === 'string' && value.length > 0 && VALID_SCALES.has(value);
}

/** Type guard for LicenseBillingCycle. */
export function isLicenseBillingCycle(value: string): value is LicenseBillingCycle {
  return typeof value === 'string' && value.length > 0 && VALID_CYCLES.has(value);
}

function normalizeModules(raw: readonly string[] | undefined): readonly string[] | null {
  if (raw === undefined || raw.length === 0) return [];
  const unique = new Set<string>();
  for (const mod of raw) {
    const slug = mod.trim().toLowerCase();
    if (!VALID_MODULES.has(slug)) return null;
    unique.add(slug);
  }
  return [...unique].sort();
}

function rejectIntent(reason: CheckoutRejectReason, error: string): CheckoutIntentResult {
  return { ok: false, reason, error };
}

function validateCheckoutInput(
  input: CheckoutIntentInput,
): { readonly slug: string; readonly action: CheckoutAction; readonly modules: readonly string[] } | CheckoutIntentResult {
  const slug = input.appSlug.trim().toLowerCase();
  if (!VALID_SLUG.test(slug)) return rejectIntent('INVALID_INPUT', `Invalid app slug: ${input.appSlug}`);
  if (!isLicenseScaleTier(input.scale)) return rejectIntent('INVALID_INPUT', `Invalid scale tier: ${String(input.scale)}`);
  if (!isLicenseBillingCycle(input.billingCycle)) {
    return rejectIntent('INVALID_INPUT', `Invalid billing cycle: ${String(input.billingCycle)}`);
  }
  const action = input.action ?? 'checkout';
  if (!VALID_ACTIONS.has(action)) return rejectIntent('INVALID_INPUT', `Invalid checkout action: ${action}`);
  const modules = normalizeModules(input.modules);
  if (modules === null) return rejectIntent('INVALID_INPUT', 'One or more requested module slugs are unrecognized');
  return { slug, action, modules };
}

/**
 * Verifies local EULA & B2B/CPA Indemnity acceptance and builds a strictly zero-PII
 * user-initiated checkout handoff URL to infinitesystems.org/account.
 */
export function buildPaidCheckoutIntent(dataDir: string, input: CheckoutIntentInput): CheckoutIntentResult {
  const validated = validateCheckoutInput(input);
  if ('ok' in validated) return validated;

  const terms = checkTermsStatus(dataDir);
  if (!terms.accepted) {
    const reason: CheckoutRejectReason =
      terms.reason === 'not-accepted' ? 'EULA_ACCEPTANCE_REQUIRED' : 'EULA_REACCEPTANCE_REQUIRED';
    return rejectIntent(
      reason,
      'Review and accept the Infinite Systems LLC EULA, $0 liability cap, and B2B/CPA indemnity terms before checkout.',
    );
  }

  const params = new URLSearchParams({
    action: validated.action,
    source: 'in_app',
    app: validated.slug,
    scale: input.scale,
    cycle: input.billingCycle,
    eula_v: terms.currentTermsVersion,
    eula_sha256: terms.currentTermsHash,
  });
  if (validated.modules.length > 0) params.set('modules', validated.modules.join(','));

  return {
    ok: true,
    checkoutUrl: `${INFINITE_SYSTEMS_ORIGIN}/account?${params.toString()}`,
    action: validated.action,
    appSlug: validated.slug,
    scale: input.scale,
    billingCycle: input.billingCycle,
    modules: validated.modules,
    eulaVersion: terms.currentTermsVersion,
    eulaHash: terms.currentTermsHash,
    perpetualFallbackNotice: PERPETUAL_FALLBACK_NOTICE,
    telemetrySent: false,
  };
}
