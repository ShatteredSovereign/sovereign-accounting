/**
 * Round 6 UI components: Enhanced Ctrl+K Command Palette, Inline Owner Permission Drawer,
 * Multi-Monitor Pop-Out Follow/Pin Bar, One-Click Engagement Binder Card, and 3-Layer Workspace Card.
 */
import { detectSnoopingAlerts, loadClientAclState, readClientAccessAudit } from '../../acl/index.ts';
import { listBinderPresets } from '../../binder/index.ts';
import {
  buildPopoutUrl,
  loadWorkspaceState,
  resolveWorkspaceConfig,
  type PopoutRouteParams,
} from '../../workspace/index.ts';
import { escapeHtml, renderBadge, renderCard, renderModalDrawer } from '../design-system/index.ts';
import { listWorkspaceClients, type UiWorkspaceSession } from '../workspace-state.ts';

/** Renders the enhanced ACL-filtered Ctrl+K Command Palette drawer. */
export function renderEnhancedCommandPaletteDrawer(): string {
  return renderModalDrawer({
    id: 'sov-cmd-drawer',
    title: 'Command Palette (Ctrl+K)',
    bodyHtml: [
      '<input id="sov-cmd-input" data-testid="cmd-palette-input" class="sov-input sov-full sov-mb-sm" placeholder="Search clients, accounts, reports, custom reports, Help Wiki, actions..."/>',
      '<div id="sov-cmd-results" data-testid="cmd-palette-results" class="sov-stack-sm">',
      '<a class="sov-btn" data-testid="cmd-link-home" href="/">Home</a>',
      '<a class="sov-btn" data-testid="cmd-link-transactions" href="/transactions">Transactions</a>',
      '<a class="sov-btn" data-testid="cmd-link-reconcile" href="/reconcile">Reconcile</a>',
      '<a class="sov-btn" data-testid="cmd-link-period-close" href="/period-close">Period Close</a>',
      '<a class="sov-btn" data-testid="cmd-link-arap" href="/arap">Invoices &amp; Bills</a>',
      '<a class="sov-btn" data-testid="cmd-link-reports" href="/reports">Reports &amp; Tax Packet</a>',
      '<a class="sov-btn" data-testid="cmd-link-firm" href="/firm">Firm Binder</a>',
      '</div>',
    ].join(''),
  });
}

function renderPendingRequestsHtml(session: UiWorkspaceSession): string {
  const state = loadClientAclState(session.dataDir);
  const pending = state.requests.filter((r) => r.status === 'pending');
  if (pending.length === 0) {
    return '<div id="sov-acl-requests-list" data-testid="acl-requests-list" class="sov-metric-sub">No pending staff access requests.</div>';
  }
  const rows = pending
    .map(
      (r) =>
        `<div class="sov-card sov-mb-sm" data-request-id="${escapeHtml(r.requestId)}">` +
        `<div><strong>${escapeHtml(r.seatName)}</strong> → <code>${escapeHtml(r.clientId)}</code>: ${escapeHtml(r.reason)}</div>` +
        `<div class="sov-row sov-mt-sm">` +
        `<button type="button" class="sov-btn sov-btn-primary" data-r6-act="acl-approve" data-req-id="${escapeHtml(r.requestId)}" data-scope="session">Approve (Session)</button>` +
        `<button type="button" class="sov-btn" data-r6-act="acl-approve" data-req-id="${escapeHtml(r.requestId)}" data-scope="24h">24h</button>` +
        `<button type="button" class="sov-btn" data-r6-act="acl-approve" data-req-id="${escapeHtml(r.requestId)}" data-scope="permanent">Permanent</button>` +
        `<button type="button" class="sov-btn" data-r6-act="acl-deny" data-req-id="${escapeHtml(r.requestId)}">Deny</button>` +
        `</div></div>`,
    )
    .join('');
  return `<div id="sov-acl-requests-list" data-testid="acl-requests-list">${rows}</div>`;
}

/** Renders the Inline Owner Permission Drawer (no separate admin login). */
export function renderOwnerAclDrawer(session: UiWorkspaceSession): string {
  const aclState = loadClientAclState(session.dataDir);
  const auditEntries = readClientAccessAudit(session.dataDir);
  const alerts = detectSnoopingAlerts(auditEntries, aclState);
  const clients = listWorkspaceClients(session.rootDir);
  const activeClientId = session.contextBus.getState().activeCompanyId || clients[0]?.client || 'default';
  const alertBadge = alerts.length > 0
    ? renderBadge(`${alerts.length} Snooping Alert(s)`, 'danger')
    : renderBadge('0 Snooping Alerts', 'ok');

  return renderModalDrawer({
    id: 'sov-acl-drawer',
    title: 'Owner Permissions & Client ACLs',
    bodyHtml: [
      `<div class="sov-row sov-mb-sm">${alertBadge}<span class="sov-metric-sub">${auditEntries.length} workstation audit entries</span></div>`,
      '<div class="sov-stack-sm sov-mb-sm">',
      `<label class="sov-label">Client ID<input id="sov-acl-client-id" data-testid="acl-client-id" class="sov-input sov-full" value="${escapeHtml(activeClientId)}"/></label>`,
      '<label class="sov-label">Access Tier<select id="sov-acl-tier" data-testid="acl-tier-select" class="sov-select sov-full"><option value="standard">Standard Firm</option><option value="assigned_only">Assigned-Team Only</option><option value="partner_only">Partner-Only / VIP Restricted</option></select></label>',
      '<label class="sov-label">Assigned team member IDs (separated by commas)<input id="sov-acl-assigned" data-testid="acl-assigned-input" class="sov-input sov-full" placeholder="Enter team member IDs"/></label>',
      '<button type="button" id="sov-acl-save-btn" data-testid="btn-acl-save-policy" class="sov-btn sov-btn-primary">Save Client ACL Policy</button>',
      '</div>',
      '<hr/>',
      '<div class="sov-stack-sm sov-mb-sm">',
      '<div class="sov-label">1-Click Staff Access Request</div>',
      '<input id="sov-acl-req-reason" data-testid="acl-req-reason" class="sov-input sov-full" placeholder="Reason (e.g. Reviewing Q4 WIP tie-out)"/>',
      '<button type="button" id="sov-acl-req-btn" data-testid="btn-acl-request" class="sov-btn">Request Access</button>',
      '</div>',
      '<hr/>',
      '<div class="sov-label sov-mb-sm">Pending Access Requests</div>',
      renderPendingRequestsHtml(session),
      '<div id="sov-acl-status" data-testid="acl-status" class="sov-metric-sub sov-mt-sm" role="status"></div>',
    ].join(''),
  });
}

/** Renders the streamlined Multi-Monitor Pop-Out Follow/Pin bar when ?popout=1 is active. */
export function renderPopoutBanner(popout: PopoutRouteParams): string {
  if (!popout.popout) return '';
  const modeLabel = popout.mode === 'follow' ? 'FOLLOW (Live Inspector)' : 'PIN (Frozen Side-by-Side)';
  const viewLabel = popout.view ? ` · ${popout.view.toUpperCase()}` : '';
  return [
    `<div id="sov-popout-bar" data-testid="popout-bar" data-sync-mode="${escapeHtml(popout.mode)}" class="sov-card sov-mb-sm">`,
    '<div class="sov-row">',
    `<strong>Pop-Out Monitor Window${escapeHtml(viewLabel)}</strong>`,
    `<button type="button" id="sov-popout-mode-toggle" data-testid="popout-mode-toggle" class="sov-btn sov-btn-primary">${escapeHtml(modeLabel)}</button>`,
    `<span id="sov-drilldown-banner" data-testid="drilldown-banner" class="sov-metric-sub">${popout.accountCode ? `Focused account: ${escapeHtml(popout.accountCode)}` : 'Listening on sovereign-drilldown-v1...'}</span>`,
    '</div></div>',
  ].join('');
}

function renderPopoutLauncherCard(summary: string): string {
  return renderCard({
    title: 'Multi-Monitor Pop-Out & Cross-Window Linked Drill-Down',
    bodyHtml: [
      '<div class="sov-row">',
      `<a class="sov-btn" target="_blank" rel="noopener" data-testid="btn-popout-gl" href="${escapeHtml(buildPopoutUrl('/reports', 'follow', { view: 'gl' }))}">Pop Out GL (Follow)</a>`,
      `<a class="sov-btn" target="_blank" rel="noopener" data-testid="btn-popout-tb" href="${escapeHtml(buildPopoutUrl('/reports', 'follow', { view: 'trial-balance' }))}">Pop Out TB (Follow)</a>`,
      `<a class="sov-btn" target="_blank" rel="noopener" data-testid="btn-popout-bs" href="${escapeHtml(buildPopoutUrl('/reports', 'pin', { view: 'balance-sheet' }))}">Pop Out BS (Pin)</a>`,
      `<a class="sov-btn" target="_blank" rel="noopener" data-testid="btn-popout-pnl" href="${escapeHtml(buildPopoutUrl('/reports', 'pin', { view: 'pnl' }))}">Pop Out P&amp;L (Pin)</a>`,
      '</div>',
      summary,
    ].join(''),
  });
}

function renderBinderExportCard(presetOpts: string): string {
  return renderCard({
    title: 'One-Click Engagement Binder Export',
    bodyHtml: [
      '<div id="sov-binder-card" class="sov-row">',
      `<select id="sov-binder-preset" data-testid="binder-preset-select" class="sov-select">${presetOpts}</select>`,
      '<input id="sov-binder-period" data-testid="binder-period-input" class="sov-input" value="2026-12" placeholder="YYYY-MM"/>',
      '<button type="button" id="sov-binder-export-btn" data-testid="btn-binder-export" class="sov-btn sov-btn-primary">Export Engagement Binder</button>',
      '</div>',
      '<div id="sov-binder-status" data-testid="binder-status" class="sov-metric-sub sov-mt-sm" role="status">Generates formatted 5-tab .xlsx, indexed print-ready binder.html, YYYY-MM_*.csv files, and SHA-256 manifest.</div>',
    ].join(''),
  });
}

function renderCustomReportsCard(): string {
  return renderCard({
    title: 'Saved Custom Reports & 3-Layer Preferences',
    bodyHtml: [
      '<div class="sov-row">',
      '<input id="sov-crep-name" data-testid="crep-name-input" class="sov-input" placeholder="Custom report name (e.g. Q4 Cash P&L)"/>',
      '<select id="sov-crep-basis" data-testid="crep-basis-select" class="sov-select"><option value="accrual">Accrual</option><option value="cash">Cash</option></select>',
      '<select id="sov-crep-scope" data-testid="crep-scope-select" class="sov-select"><option value="client">This Client</option><option value="firm">Firm-Wide</option></select>',
      '<button type="button" id="sov-crep-save-btn" data-testid="btn-crep-save" class="sov-btn">Save Custom Report</button>',
      '</div>',
      '<div id="sov-crep-status" data-testid="crep-status" class="sov-metric-sub sov-mt-sm" role="status"></div>',
    ].join(''),
  });
}

/** Renders the Multi-Monitor Pop-Out buttons, One-Click Engagement Binder Export card, and 3-Layer Custom Reports card on /reports. */
export function renderRound6ReportsCards(session: UiWorkspaceSession): string {
  const seatId = session.contextBus.getState().activeSeatId || 'owner';
  const clientId = session.contextBus.getState().activeCompanyId || 'default';
  const resolved = resolveWorkspaceConfig(loadWorkspaceState(session.dataDir), seatId, clientId);
  const presetOpts = listBinderPresets()
    .map((p) => `<option value="${escapeHtml(p.id)}"${p.id === resolved.binderPreset ? ' selected' : ''}>${escapeHtml(p.label)}</option>`)
    .join('');
  const summary = `<p class="sov-metric-sub sov-mt-sm">Active 3-layer workspace: mode=<strong>${escapeHtml(resolved.defaultMode)}</strong> · basis=<strong>${escapeHtml(resolved.basis)}</strong> · ${resolved.layouts.length} layout(s) · ${resolved.customReports.length} custom report(s)</p>`;
  return [renderPopoutLauncherCard(summary), renderBinderExportCard(presetOpts), renderCustomReportsCard()].join('\n');
}
