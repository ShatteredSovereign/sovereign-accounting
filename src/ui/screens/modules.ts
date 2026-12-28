/**
 * In-App Modules & Add-Ons screen (sovereign.module.v1).
 * Toggling a module OFF hides its UI/nav only and never deletes or mutates disk data.
 */
import { listModulesWithState, type ModuleManifest } from '../../modules/index.ts';
import { escapeHtml, renderBadge, renderCard } from '../design-system/index.ts';
import type { UiWorkspaceSession } from '../workspace-state.ts';
import { noteFeatureGuideVisit } from '../feature-guide.ts';

function renderModuleRow(mod: ModuleManifest & { readonly enabled: boolean }): string {
  const statusBadge = mod.enabled ? renderBadge('ON', 'ok') : renderBadge('OFF', 'neutral');
  const toggleBtn = mod.required
    ? '<span class="sov-metric-sub">Required Core</span>'
    : `<button type="button" class="sov-btn ${mod.enabled ? '' : 'sov-btn-primary'}" data-testid="toggle-module-${escapeHtml(mod.id)}" data-action="toggle-module" data-module-id="${escapeHtml(mod.id)}" data-next-enabled="${mod.enabled ? 'false' : 'true'}">${mod.enabled ? 'Turn OFF' : 'Turn ON'}</button>`;
  return [
    `<tr data-testid="module-row-${escapeHtml(mod.id)}">`,
    `<td><strong>${escapeHtml(mod.name)}</strong><div class="sov-metric-sub">${escapeHtml(mod.moduleContractTag)} · ${escapeHtml(mod.description)}</div></td>`,
    `<td>${statusBadge}</td>`,
    `<td>${toggleBtn}</td>`,
    '</tr>',
  ].join('');
}

/** Renders the Modules & Add-Ons management page. */
export function renderModulesScreen(session: UiWorkspaceSession): string {
  noteFeatureGuideVisit(session.dataDir, 'modules');
  const modules = listModulesWithState(session.dataDir);
  const rows = modules.map(renderModuleRow).join('');
  const tableHtml = [
    '<p class="sov-metric-sub">Contract: <code>sovereign.module.v1</code>. Turning a module OFF hides its UI and navigation only — your SQLite books, schedules, payroll runs, and documents on disk are never deleted or modified.</p>',
    '<div class="sov-table-wrap"><table class="sov-table"><thead><tr><th>Module</th><th>Status</th><th>Action</th></tr></thead>',
    `<tbody>${rows}</tbody></table></div>`,
    '<div id="sov-modules-status" data-testid="modules-status" class="sov-metric-sub sov-mt-sm" role="status"></div>',
  ].join('');
  return [
    '<div><h1 class="sov-h1">Modules &amp; Add-Ons</h1><p class="sov-metric-sub">Enable or hide bolted-in Sovereign modules non-destructively.</p></div>',
    renderCard({ title: 'Installed Suite Modules (sovereign.module.v1)', bodyHtml: tableHtml }),
  ].join('\n');
}
