/**
 * Non-intrusive "License & Billing" footer panel for the local web UI.
 *
 * Strictly user-initiated external links to infinitesystems.org (zero background
 * network requests, zero telemetry, zero cookies, zero inline scripts).
 */
import { buildBillingLinks, PERPETUAL_FALLBACK_NOTICE } from '../support/billing-links.ts';

export const BILLING_PANEL_ID = 'sov-license-billing';

/** Whether the panel may embed inline style or omit it for strict-CSP apps. */
export type BillingPanelCspMode = 'inline' | 'external';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const INLINE_STYLE =
  '.sov-license-billing{margin:12px 16px 16px;padding:10px 12px;border:1px solid currentColor;' +
  'border-radius:6px;font-size:12px;opacity:.88}.sov-license-billing-links{display:flex;flex-wrap:wrap;' +
  'gap:8px 12px;margin:6px 0}.sov-license-billing p{margin:4px 0 0;opacity:.85}';

/** Renders the License & Billing panel with strictly user-initiated external links. */
export function renderBillingPanel(appSlug: string, mode: BillingPanelCspMode = 'inline'): string {
  const links = buildBillingLinks(appSlug);
  const upgrade = escapeHtml(links.upgradeUrl);
  const manage = escapeHtml(links.manageSubscriptionUrl);
  const pricing = escapeHtml(links.pricingUrl);
  const notice = escapeHtml(PERPETUAL_FALLBACK_NOTICE);
  const style = mode === 'inline' ? `<style>${INLINE_STYLE}</style>` : '';
  return [
    `<footer class="sov-license-billing" id="${BILLING_PANEL_ID}" data-testid="license-billing">`,
    '<strong>License &amp; Billing</strong>',
    '<div class="sov-license-billing-links">',
    `<a href="${upgrade}" target="_blank" rel="noopener noreferrer" data-testid="billing-upgrade-link">Upgrade License (100% Credit)</a>`,
    `<a href="${manage}" target="_blank" rel="noopener noreferrer" data-testid="billing-manage-link">Manage or Cancel Renewal</a>`,
    `<a href="${pricing}" target="_blank" rel="noopener noreferrer" data-testid="billing-pricing-link">Pricing &amp; Packages</a>`,
    '</div>',
    `<p data-testid="billing-notice">${notice}</p>`,
    '</footer>',
    style,
  ].join('');
}

const BODY_END = '</body></html>';

/** Inserts the License & Billing panel immediately before the final `</body></html>`. */
export function injectBillingPanel(html: string, appSlug: string, mode: BillingPanelCspMode = 'inline'): string {
  const idx = html.lastIndexOf(BODY_END);
  if (idx < 0) return html;
  return html.slice(0, idx) + renderBillingPanel(appSlug, mode) + html.slice(idx);
}
