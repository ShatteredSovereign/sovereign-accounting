/**
 * Paid License, EULA & B2B/CPA Indemnity Checkout + Offline Ed25519 Activation screen (/license).
 * Zero background phone-home: every checkout or upgrade link is strictly user-initiated,
 * gated on local EULA/indemnity acceptance, and activated offline with Ed25519 keys.
 */
import { BUNDLED_TERMS_TEXT, TERMS_VERSION, checkTermsStatus, getActiveLicenseStatus } from '../../compliance/index.ts';
import { EMBEDDED_LICENSE_PUBLIC_KEY } from '../../support/license-public-key.ts';
import { buildBillingLinks, PERPETUAL_FALLBACK_NOTICE } from '../../support/billing-links.ts';
import { escapeHtml, renderBadge, renderCard } from '../design-system/index.ts';
import type { UiWorkspaceSession } from '../workspace-state.ts';

function renderLicenseStatusSummary(session: UiWorkspaceSession): string {
  const status = getActiveLicenseStatus(session.dataDir, session.licensePublicKey);
  const badgeTone = status.status === 'active' ? 'ok' : status.status === 'tampered' ? 'warn' : 'neutral';
  const links = buildBillingLinks('sovereign-accounting');
  return [
    `<p>Current Status: ${renderBadge(status.status.toUpperCase(), badgeTone)} · Tier: <strong>${escapeHtml(status.tier)}</strong> · Type: <strong>${escapeHtml(status.licenseType)}</strong></p>`,
    `<p class="sov-metric-sub">Entitled Through: ${escapeHtml(status.entitledThrough ?? 'Perpetual / Community')} · Key Fingerprint: <code>${escapeHtml(status.keyFingerprint ?? 'none')}</code></p>`,
    `<p class="sov-metric-sub" data-testid="license-perpetual-notice">${escapeHtml(status.notice || PERPETUAL_FALLBACK_NOTICE)}</p>`,
    `<p class="sov-metric-sub" data-testid="license-public-key">Embedded production Ed25519 verification key: <code>${escapeHtml(session.licensePublicKey || EMBEDDED_LICENSE_PUBLIC_KEY)}</code></p>`,
    '<div class="sov-inline-row">',
    `<a class="sov-btn" href="${escapeHtml(links.manageSubscriptionUrl)}" target="_blank" rel="noopener noreferrer">Manage or Cancel Renewal</a> `,
    `<a class="sov-btn" href="${escapeHtml(links.pricingUrl)}" target="_blank" rel="noopener noreferrer">Published Pricing</a>`,
    '</div>',
  ].join('');
}

function renderEulaGateBody(session: UiWorkspaceSession): string {
  const terms = checkTermsStatus(session.dataDir);
  const badge = terms.accepted ? renderBadge('ACCEPTED', 'ok') : renderBadge('REQUIRED', 'warn');
  return [
    `<p>EULA &amp; B2B/CPA Indemnity Status: ${badge} · Version <code>${escapeHtml(TERMS_VERSION)}</code></p>`,
    `<pre class="sov-terms-box" data-testid="license-eula-text">${escapeHtml(BUNDLED_TERMS_TEXT)}</pre>`,
    '<div class="sov-stack">',
    '<label>Accepted By <input id="sov-eula-by" class="sov-input" placeholder="Your full name"/></label>',
    '<label>Firm / Entity (optional) <input id="sov-eula-firm" class="sov-input" placeholder="Your CPA firm or business"/></label>',
    '<label><input id="sov-eula-check" type="checkbox" data-testid="license-eula-check"/> I accept the Infinite Systems LLC EULA, $0 liability cap, and B2B/CPA firm indemnification.</label>',
    '<div><button type="button" class="sov-btn sov-btn-primary" data-action="license-accept-eula" data-testid="license-eula-btn">Record Local EULA Acceptance</button> <span id="sov-eula-status" class="sov-metric-sub" role="status"></span></div>',
    '</div>',
  ].join('');
}

function renderCheckoutAndActivationBody(): string {
  return [
    '<div class="sov-stack">',
    '<label>Scale Tier <select id="sov-checkout-scale" class="sov-select"><option value="personal">Personal</option><option value="business">Business</option><option value="practice" selected>Solo CPA / Practice</option><option value="firm">Firm</option></select></label>',
    '<label>Billing Cycle <select id="sov-checkout-cycle" class="sov-select"><option value="upfront" selected>Upfront Perpetual</option><option value="annual">Annual Updates</option><option value="monthly">Monthly Updates</option></select></label>',
    '<div><button type="button" class="sov-btn sov-btn-primary" data-action="license-build-checkout" data-testid="license-checkout-btn">Generate User-Initiated Checkout Link</button></div>',
    '<div id="sov-checkout-output" class="sov-metric-sub" role="status"></div>',
    '<hr/>',
    '<label>Paste Signed Ed25519 License Key (<code>SOV1...</code>)<textarea id="sov-license-key-input" class="sov-input" rows="3" placeholder="SOV1.<payload>.<signature>"></textarea></label>',
    '<div><button type="button" class="sov-btn sov-btn-primary" data-action="license-activate" data-testid="license-activate-btn">Activate Key Offline</button> <button type="button" class="sov-btn" data-action="license-deactivate">Revert to Community</button> <span id="sov-activate-status" class="sov-metric-sub" role="status"></span></div>',
    '</div>',
  ].join('');
}

/** Renders the /license workspace screen. */
export function renderLicenseScreen(session: UiWorkspaceSession): string {
  return [
    renderCard({ title: 'Local License & Perpetual Fallback Status', bodyHtml: renderLicenseStatusSummary(session) }),
    renderCard({ title: 'Step 1 — EULA & B2B/CPA Indemnity Gate', bodyHtml: renderEulaGateBody(session) }),
    renderCard({ title: 'Step 2 & 3 — Paid Checkout Handoff & Offline Ed25519 Activation', bodyHtml: renderCheckoutAndActivationBody() }),
    renderCard({
      title: 'Updates (manual only, zero background phone-home)',
      bodyHtml: '<p class="sov-metric-sub">Sovereign Accounting never checks for updates in the background.</p><div class="sov-row"><button type="button" class="sov-btn" data-testid="btn-check-updates" data-action="check-updates">Check for Updates</button><button type="button" class="sov-btn sov-btn-primary" data-testid="btn-apply-update" data-action="apply-update" hidden>Download &amp; Install Update</button><a class="sov-btn" data-testid="link-download-update" href="#" target="_blank" rel="noopener noreferrer" hidden>Direct download</a></div><div id="sov-update-status" data-testid="update-status" class="sov-metric-sub" role="status"></div>',
    }),
  ].join('');
}
