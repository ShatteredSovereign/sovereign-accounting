/**
 * Sibling UI Hub screen (/hub).
 * Lets users register loopback endpoints for all 7 sibling Sovereign Suite web UIs,
 * probe live reachability, and switch full sibling UIs inside a same-origin proxied iframe (/hub/<slug>/).
 */
import { SIBLING_UI_CATALOG, loadSiblingEndpoints, type SiblingAppDescriptor } from '../../modules/index.ts';
import { escapeHtml, renderBadge, renderCard } from '../design-system/index.ts';
import type { UiWorkspaceSession } from '../workspace-state.ts';

function renderSiblingRow(desc: SiblingAppDescriptor, configuredUrl: string | null): string {
  const status = configuredUrl === null ? renderBadge('Not Set', 'neutral') : renderBadge('Registered', 'ok');
  const defaultPlaceholder = `http://127.0.0.1:${String(desc.defaultPort)}`;
  return [
    `<tr data-testid="hub-row-${escapeHtml(desc.slug)}">`,
    `<td><strong>${escapeHtml(desc.name)}</strong><div class="sov-metric-sub">${escapeHtml(desc.packageName)} · <code>${escapeHtml(desc.cliBin)} ui --port ${String(desc.defaultPort)}</code></div></td>`,
    `<td>${status}</td>`,
    `<td><input class="sov-input" type="url" data-hub-url="${escapeHtml(desc.slug)}" value="${escapeHtml(configuredUrl ?? '')}" placeholder="${defaultPlaceholder}"/></td>`,
    '<td>',
    `<button type="button" class="sov-btn sov-btn-primary" data-action="hub-save" data-slug="${escapeHtml(desc.slug)}">Save</button> `,
    `<button type="button" class="sov-btn" data-action="hub-open" data-slug="${escapeHtml(desc.slug)}">Open in Hub</button> `,
    `<a class="sov-btn" href="/hub/${escapeHtml(desc.slug)}/" target="_blank" rel="noopener noreferrer">Pop Out</a>`,
    '</td>',
    '</tr>',
  ].join('');
}

/** Renders the Sibling UI Hub screen with same-origin proxy configuration and embedded workspace frame. */
export function renderHubScreen(session: UiWorkspaceSession): string {
  const stored = loadSiblingEndpoints(session.dataDir);
  const rows = SIBLING_UI_CATALOG.map((desc) => renderSiblingRow(desc, stored.get(desc.slug)?.baseUrl ?? null)).join('');
  const firstConfigured = SIBLING_UI_CATALOG.find((desc) => stored.has(desc.slug)) ?? SIBLING_UI_CATALOG[0];
  const initialSrc = firstConfigured === undefined ? '/hub/tax-prep/' : `/hub/${firstConfigured.slug}/`;

  const configTable = [
    '<p class="sov-metric-sub">All sibling module UIs are reverse-proxied strictly over loopback (<code>127.0.0.1</code> / <code>localhost</code>) at <code>/hub/&lt;slug&gt;/</code> with zero external network calls.</p>',
    '<div class="sov-inline-row"><button type="button" class="sov-btn" data-action="hub-probe" data-testid="hub-probe-btn">Probe Local Endpoints</button><span id="sov-hub-status" class="sov-metric-sub" role="status"></span></div>',
    '<table class="sov-table" data-testid="hub-siblings-table">',
    '<thead><tr><th>Sibling Module</th><th>Status</th><th>Loopback URL</th><th>Actions</th></tr></thead>',
    `<tbody>${rows}</tbody></table>`,
  ].join('');

  const frameHtml = [
    `<div class="sov-metric-sub" id="sov-hub-frame-label">Active proxied module: <code>${escapeHtml(initialSrc)}</code></div>`,
    `<iframe id="sov-hub-iframe" data-testid="hub-iframe" src="${escapeHtml(initialSrc)}" title="Sovereign Sibling Module UI" class="sov-hub-iframe"></iframe>`,
  ].join('');

  return [
    renderCard({ title: 'Sibling Suite UI Hub (Same-Origin Loopback Proxy)', bodyHtml: configTable }),
    renderCard({ title: 'Embedded Sibling Workspace', bodyHtml: frameHtml }),
  ].join('');
}
