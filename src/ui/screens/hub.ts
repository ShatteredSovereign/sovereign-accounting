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
  return [
    `<tr data-testid="hub-row-${escapeHtml(desc.slug)}">`,
    `<td><strong>${escapeHtml(desc.name)}</strong></td>`,
    `<td>${status}</td>`,
    `<td><input class="sov-input" type="url" data-hub-url="${escapeHtml(desc.slug)}" value="${escapeHtml(configuredUrl ?? '')}" placeholder="Enter the address of this module"/></td>`,
    '<td>',
    `<button type="button" class="sov-btn sov-btn-primary" data-action="hub-save" data-slug="${escapeHtml(desc.slug)}">Save</button> `,
    `<button type="button" class="sov-btn" data-action="hub-open" data-slug="${escapeHtml(desc.slug)}">Open here</button> `,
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
    '<p class="sov-metric-sub">Open other Sovereign Suite modules on this computer. Your information stays on this computer.</p>',
    '<div class="sov-inline-row"><button type="button" class="sov-btn" data-action="hub-probe" data-testid="hub-probe-btn">Check available modules</button><span id="sov-hub-status" class="sov-metric-sub" role="status"></span></div>',
    '<table class="sov-table" data-testid="hub-siblings-table">',
    '<thead><tr><th>Module</th><th>Status</th><th>Address on this computer</th><th>Actions</th></tr></thead>',
    `<tbody>${rows}</tbody></table>`,
  ].join('');

  const frameHtml = [
    `<div class="sov-metric-sub" id="sov-hub-frame-label">Selected module: ${escapeHtml(firstConfigured?.name ?? 'Tax Prep')}</div>`,
    `<iframe id="sov-hub-iframe" data-testid="hub-iframe" src="${escapeHtml(initialSrc)}" title="Selected Sovereign module" class="sov-hub-iframe"></iframe>`,
  ].join('');

  return [
    renderCard({ title: 'Other Sovereign Suite modules', bodyHtml: configTable }),
    renderCard({ title: 'Selected module', bodyHtml: frameHtml }),
  ].join('');
}
