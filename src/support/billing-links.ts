/**
 * Strictly user-initiated, zero-PII License & Billing handoff URLs.
 *
 * Constructs deterministic links to infinitesystems.org for upgrading a license
 * (100% Pay-the-Difference credit) or managing / canceling an update renewal.
 * Never opens a socket, never sets cookies, and never embeds user or client PII.
 */
import type { SupportInfo } from './support-info.ts';

export const INFINITE_SYSTEMS_ORIGIN = 'https://infinitesystems.org';
export const PERPETUAL_FALLBACK_NOTICE =
  'Strictly user-initiated. This app never phones home in the background; canceling updates keeps your perpetual release working offline.';

const VALID_APP_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Deterministic, zero-PII billing handoff URLs for a Sovereign Suite app. */
export interface BillingLinks {
  readonly app: string;
  readonly upgradeUrl: string;
  readonly manageSubscriptionUrl: string;
  readonly pricingUrl: string;
}

/** Local license status combined with user-initiated billing handoff URLs. */
export interface BillingSummary {
  readonly app: string;
  readonly appSlug: string;
  readonly version: string;
  readonly entitlementTier: SupportInfo['entitlementTier'];
  readonly licenseType: SupportInfo['licenseType'];
  readonly entitledThrough: string | null;
  readonly upgradeUrl: string;
  readonly manageSubscriptionUrl: string;
  readonly pricingUrl: string;
  readonly notice: string;
}

/** Builds deterministic, zero-PII upgrade, manage/cancel, and pricing URLs for an app slug. */
export function buildBillingLinks(appSlug: string): BillingLinks {
  const slug = appSlug.trim().toLowerCase();
  if (!VALID_APP_SLUG.test(slug)) {
    throw new RangeError(`Invalid Sovereign app slug: ${appSlug}`);
  }
  const encoded = encodeURIComponent(slug);
  return {
    app: slug,
    upgradeUrl: `${INFINITE_SYSTEMS_ORIGIN}/account?action=upgrade&source=in_app&app=${encoded}`,
    manageSubscriptionUrl: `${INFINITE_SYSTEMS_ORIGIN}/account?action=manage-subscription&source=in_app&app=${encoded}`,
    pricingUrl: `${INFINITE_SYSTEMS_ORIGIN}/pricing?source=in_app&app=${encoded}`,
  };
}

/** Combines local zero-PII license status with deterministic billing handoff URLs. */
export function buildBillingSummary(info: SupportInfo, appSlug: string): BillingSummary {
  const links = buildBillingLinks(appSlug);
  return {
    app: info.app,
    appSlug: links.app,
    version: info.version,
    entitlementTier: info.entitlementTier,
    licenseType: info.licenseType,
    entitledThrough: info.entitledThrough,
    upgradeUrl: links.upgradeUrl,
    manageSubscriptionUrl: links.manageSubscriptionUrl,
    pricingUrl: links.pricingUrl,
    notice: PERPETUAL_FALLBACK_NOTICE,
  };
}

/** Formats the License & Billing summary as readable plain text. */
export function formatBillingText(summary: BillingSummary): string {
  return [
    '--- Sovereign License & Billing (zero PII, offline-first) ---',
    `app: ${summary.app}`,
    `version: ${summary.version}`,
    `entitlementTier: ${summary.entitlementTier}`,
    `licenseType: ${summary.licenseType}`,
    `entitledThrough: ${summary.entitledThrough ?? 'null'}`,
    `Upgrade License (100% Credit): ${summary.upgradeUrl}`,
    `Manage or Cancel Renewal: ${summary.manageSubscriptionUrl}`,
    `Pricing & Packages: ${summary.pricingUrl}`,
    `Note: ${summary.notice}`,
    '--- end License & Billing ---',
  ].join('\n');
}

/** Formats the License & Billing summary as deterministic JSON. */
export function formatBillingJson(summary: BillingSummary): string {
  return JSON.stringify(
    {
      app: summary.app,
      appSlug: summary.appSlug,
      version: summary.version,
      entitlementTier: summary.entitlementTier,
      licenseType: summary.licenseType,
      entitledThrough: summary.entitledThrough,
      upgradeUrl: summary.upgradeUrl,
      manageSubscriptionUrl: summary.manageSubscriptionUrl,
      pricingUrl: summary.pricingUrl,
      notice: summary.notice,
    },
    null,
    2,
  );
}
