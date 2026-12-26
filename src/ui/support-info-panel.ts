/**
 * Non-intrusive "Support Info" panel for the local web UI.
 *
 * The panel is a collapsed `<details>` block holding the zero-PII Support Info
 * header, a one-click Copy button and a `mailto:support@infinitesystems.org` link
 * whose subject and body contain only that header. Nothing is sent anywhere
 * unless the user opens their own mail client or copies the text.
 */
import { buildSupportMailto, formatSupportInfoText, getSupportInfo, type SupportInfo } from '../support/support-info.ts';
import { renderBillingPanel } from './billing-panel.ts';

export const SUPPORT_INFO_PANEL_ID = 'sov-support-info';

/** Apps whose Content-Security-Policy allows inline scripts and styles. */
export type SupportInfoCspMode = 'inline' | 'external';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const INLINE_STYLE =
  '.sov-support-info{margin:16px;font-size:12px;opacity:.85}.sov-support-info pre{white-space:pre-wrap;' +
  'user-select:all;padding:8px;border:1px solid currentColor;border-radius:6px}.sov-support-info button,' +
  '.sov-support-info a{margin-right:8px}';

const COPY_SCRIPT =
  "(function(){var b=document.getElementById('sov-support-info-copy');var p=document.getElementById('sov-support-info-text');" +
  "if(!b||!p){return;}b.addEventListener('click',function(){var t=p.textContent||'';var done=function(){b.textContent='Copied';};" +
  "if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(t).then(done,function(){fallback(t,done);});}" +
  "else{fallback(t,done);}});function fallback(t,done){var a=document.createElement('textarea');a.value=t;document.body.appendChild(a);" +
  "a.select();try{if(document.execCommand('copy')){done();}}catch(_e){}document.body.removeChild(a);}})();";

/** Browser script for CSP `script-src 'self'` apps; serve it as an external asset. */
export const SUPPORT_INFO_EXTERNAL_SCRIPT = COPY_SCRIPT;

/** Renders the Support Info panel. `external` omits inline script/style for strict-CSP apps. */
export function renderSupportInfoPanel(info: SupportInfo, mode: SupportInfoCspMode = 'inline'): string {
  const text = escapeHtml(formatSupportInfoText(info));
  const mailto = escapeHtml(buildSupportMailto(info));
  const style = mode === 'inline' ? `<style>${INLINE_STYLE}</style>` : '';
  const script = mode === 'inline' ? `<script>${COPY_SCRIPT}</script>` : '';
  return [
    `<details class="sov-support-info" id="${SUPPORT_INFO_PANEL_ID}" data-testid="support-info">`,
    '<summary>Support Info</summary>',
    '<p>Optional, zero-PII details to paste into an email to support. Nothing is sent automatically.</p>',
    `<pre id="sov-support-info-text" data-testid="support-info-text">${text}</pre>`,
    '<button type="button" id="sov-support-info-copy" data-testid="support-info-copy">Copy Support Info</button>',
    `<a href="${mailto}" data-testid="support-info-email">Email Support Info</a>`,
    '</details>',
    style,
    script,
  ].join('');
}

const BODY_END = '</body></html>';

/** Inserts the panel immediately before the final `</body></html>`; returns html unchanged if absent. */
export function injectSupportInfoPanel(html: string, info: SupportInfo, mode: SupportInfoCspMode = 'inline'): string {
  const idx = html.lastIndexOf(BODY_END);
  if (idx < 0) return html;
  return html.slice(0, idx) + renderSupportInfoPanel(info, mode) + html.slice(idx);
}

/** Renders this app's Support Info panel for strict-CSP pages (no inline script or style). */
export function renderAppSupportInfoPanel(taxPackVersion: string): string {
  return renderSupportInfoPanel(getSupportInfo({ taxPackVersion }), 'external') + renderBillingPanel('accounting', 'external');
}
