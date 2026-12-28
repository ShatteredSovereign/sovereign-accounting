/**
 * ACL-Gated Global Intake Tray Drawer & Chat Filing Dropzone HTML renderers.
 * Only renders clients the active seat is permitted to access (fail-closed).
 */
import {
  listPermittedIntakeClients,
  listPermittedIntakeItems,
  type IntakeClientDescriptor,
  type IntakeTrayItem,
} from '../../intake/tray.ts';
import { activeSeatFromSession } from '../api-acl.ts';
import { escapeHtml, renderBadge, renderModalDrawer } from '../design-system/index.ts';
import { listWorkspaceClients, type UiWorkspaceSession } from '../workspace-state.ts';

function buildWorkspaceClientList(session: UiWorkspaceSession): IntakeClientDescriptor[] {
  const activeId = session.contextBus.getState().activeCompanyId || 'default';
  const discovered = listWorkspaceClients(session.rootDir).map((c) => ({
    clientId: c.client,
    name: c.name,
  }));
  if (!discovered.some((c) => c.clientId === activeId)) {
    discovered.unshift({ clientId: activeId, name: `Current (${activeId})` });
  }
  return discovered;
}

/** Returns ACL-filtered client options for the active session seat. */
export function buildPermittedClientOptionsHtml(session: UiWorkspaceSession): string {
  const seat = activeSeatFromSession(session);
  const activeId = session.contextBus.getState().activeCompanyId || 'default';
  const permitted = listPermittedIntakeClients(session.dataDir, seat, buildWorkspaceClientList(session));
  if (permitted.length === 0) {
    return '<option value="">No permitted clients</option>';
  }
  return permitted
    .map((c) => {
      const sel = c.clientId === activeId ? ' selected' : '';
      const suffix = c.clientId === activeId ? ' (Current)' : '';
      return `<option value="${escapeHtml(c.clientId)}"${sel}>${escapeHtml(c.name)}${suffix}</option>`;
    })
    .join('');
}

function renderTrayItemRow(item: IntakeTrayItem): string {
  const badge = item.flagged
    ? renderBadge(`Sanitized (${String(item.findingCount)})`, 'warn')
    : renderBadge('Clean', 'ok');
  return [
    '<li class="sov-check-row">',
    `<div><strong>${escapeHtml(item.safeFilename)}</strong> <span class="sov-metric-sub">${escapeHtml(item.clientId)} · ${escapeHtml(item.source)} · <span class="sov-mono">${escapeHtml(item.workstation)}</span></span></div>`,
    badge,
    '</li>',
  ].join('');
}

/** Renders the ACL-gated Global Intake Tray modal drawer accessible from any screen. */
export function renderGlobalIntakeTrayDrawer(session: UiWorkspaceSession): string {
  const seat = activeSeatFromSession(session);
  const opts = buildPermittedClientOptionsHtml(session);
  const items = listPermittedIntakeItems(session.dataDir, seat).slice(0, 12);
  const listHtml =
    items.length > 0
      ? items.map(renderTrayItemRow).join('')
      : '<li class="sov-metric-sub">No documents filed yet. Drop a file above to sanitize and file it.</li>';
  return renderModalDrawer({
    id: 'sov-intake-drawer',
    title: 'Global Intake Tray (ACL-Gated)',
    bodyHtml: [
      '<p class="sov-metric-sub">Drag and drop email attachments or documents to file into your active client or route to another permitted client without leaving this screen. Every file is sanitized for invisible Unicode, prompt-injection, and spreadsheet formulas before any model sees it.</p>',
      '<div id="sov-intake-dropzone" data-testid="intake-dropzone" class="sov-dropzone" tabindex="0" role="region" aria-label="Global Intake Dropzone">',
      '<strong class="sov-dropzone-label" data-idle-label="Drop attachment here" data-active-label="Release to ingest file">Drop attachment here</strong> or <label class="sov-btn" for="sov-intake-file-input">Choose File</label>',
      '<input id="sov-intake-file-input" data-testid="intake-file-input" type="file" hidden/>',
      '</div>',
      '<div class="sov-stack-sm sov-mt-sm">',
      `<label class="sov-metric-sub">Target Client (ACL-filtered) <select id="sov-intake-client-select" data-testid="intake-client-select" class="sov-select">${opts}</select></label>`,
      '<input id="sov-intake-filename" data-testid="intake-filename-input" class="sov-input" placeholder="Filename (e.g. client-bank-statement.csv)"/>',
      '<input id="sov-intake-note" data-testid="intake-note-input" class="sov-input" placeholder="Optional filing note"/>',
      '<button type="button" id="sov-intake-submit" data-testid="btn-intake-submit" class="sov-btn sov-btn-primary">Sanitize &amp; File to Client</button>',
      '</div>',
      '<div id="sov-intake-status" data-testid="intake-status" class="sov-metric-sub sov-mt-sm" role="status"></div>',
      `<ul id="sov-intake-list" data-testid="intake-list" class="sov-list sov-mt-sm">${listHtml}</ul>`,
    ].join(''),
  });
}
