/**
 * Self-Hosted Firm Server, Local Login, Per-Seat / Per-Client RBAC & Audit Log screen.
 * Personal & Solo Business run with zero login; 1-click opt-in upgrades to Multi-Seat Firm Server.
 */
import {
  loadFirmServerState,
  readFirmAuditEntries,
  toPublicSeat,
  verifyFirmAuditChain,
  verifyFirmSession,
  type FirmServerState,
} from '../../firm-server/index.ts';
import { escapeHtml, renderBadge, renderCard } from '../design-system/index.ts';
import type { UiWorkspaceSession } from '../workspace-state.ts';
import { renderFirmMfaCards } from './firm-mfa.ts';

function renderUpgradeCard(): string {
  return renderCard({
    title: 'Zero-Login Solo Mode (1-Click Upgrade to Multi-Seat Firm Server)',
    bodyHtml: [
      '<p class="sov-metric-sub">Personal and Solo Business workspaces run locally with zero login and zero setup friction. Upgrade to Multi-Seat Firm Server when you want Partner and Staff logins, role permissions, and Offline TOTP 2FA with printed recovery codes, plus 1-click Partner local reset. Multi-Seat mode also adds per-client access rules, segregation of duties, and an append-only audit log.</p>',
      '<div class="sov-stack-sm">',
      '<input id="sov-firm-name" data-testid="firm-upgrade-name" class="sov-input" placeholder="Firm or Business Name" value="Sovereign CPA Firm"/>',
      '<input id="sov-firm-admin-user" data-testid="firm-upgrade-user" class="sov-input" placeholder="Initial Partner Username" value="partner"/>',
      '<input id="sov-firm-admin-pass" data-testid="firm-upgrade-pass" class="sov-input" type="password" placeholder="Initial Partner Password (min 8 chars)"/>',
      '<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-upgrade-firm-server" data-action="upgrade-firm-server">Upgrade to Multi-Seat Firm Server</button>',
      '</div>',
      '<div id="sov-firm-server-status" data-testid="firm-server-status" class="sov-metric-sub sov-mt-sm" role="status"></div>',
    ].join(''),
  });
}

function renderLoginCard(session: UiWorkspaceSession, state: FirmServerState): string {
  const activeSeat = session.activeFirmToken ? verifyFirmSession(session.dataDir, session.activeFirmToken) : null;
  const authBadge = activeSeat
    ? renderBadge(`Signed in: ${activeSeat.username} (${activeSeat.role})`, 'ok')
    : renderBadge('Signed out', 'warn');
  return renderCard({
    title: `Local Firm Login — ${escapeHtml(state.firmName)}`,
    actionsHtml: authBadge,
    bodyHtml: [
      '<form id="sov-firm-login-form" data-testid="firm-login-form" class="sov-row">',
      '<input id="sov-login-user" data-testid="firm-login-user" class="sov-input" placeholder="Username"/>',
      '<input id="sov-login-pass" data-testid="firm-login-pass" class="sov-input" type="password" placeholder="Password"/>',
      '<input id="sov-login-totp" data-testid="firm-login-totp" class="sov-input" placeholder="6-digit code or recovery code"/>',
      '<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-firm-login" data-action="firm-login">Sign In</button>',
      '<button type="button" class="sov-btn" data-testid="btn-firm-logout" data-action="firm-logout">Sign Out</button>',
      '</form>',
      '<div id="sov-firm-server-status" data-testid="firm-server-status" class="sov-metric-sub sov-mt-sm" role="status"></div>',
    ].join(''),
  });
}

function renderSeatsCard(state: FirmServerState): string {
  const seatRows = state.seats
    .map((s) => toPublicSeat(s))
    .map(
      (s) =>
        `<tr><td>${escapeHtml(s.username)}</td><td>${escapeHtml(s.displayName)}</td><td>${escapeHtml(s.role)}</td><td>${escapeHtml(s.allowedClientIds === '*' ? 'All Clients' : s.allowedClientIds.join(', '))}</td></tr>`,
    )
    .join('');
  return renderCard({
    title: `Firm Seats & RBAC (${state.seats.length})`,
    bodyHtml: [
      '<div class="sov-row sov-mb-sm">',
      '<input id="sov-seat-user" data-testid="seat-new-user" class="sov-input" placeholder="New username"/>',
      '<input id="sov-seat-pass" data-testid="seat-new-pass" class="sov-input" type="password" placeholder="Password (min 8)"/>',
      '<select id="sov-seat-role" data-testid="seat-new-role" class="sov-select"><option value="preparer">Preparer</option><option value="reviewer">Reviewer</option><option value="manager">Manager</option><option value="bookkeeper">Bookkeeper</option><option value="partner">Partner</option><option value="read-only">Read-Only</option></select>',
      '<button type="button" class="sov-btn" data-testid="btn-add-seat" data-action="add-firm-seat">Add Seat</button>',
      '</div>',
      `<div class="sov-table-wrap"><table class="sov-table"><thead><tr><th>Username</th><th>Name</th><th>Role</th><th>Client Scope</th></tr></thead><tbody>${seatRows}</tbody></table></div>`,
    ].join(''),
  });
}

function renderAuditCard(dataDir: string): string {
  const auditChain = verifyFirmAuditChain(dataDir);
  const auditRows = readFirmAuditEntries(dataDir)
    .slice(-10)
    .reverse()
    .map((e) => `<tr><td>#${e.seq}</td><td>${escapeHtml(e.actorUsername)}</td><td>${escapeHtml(e.action)}</td><td>${escapeHtml(e.targetId)}</td></tr>`)
    .join('');
  return renderCard({
    title: 'Append-Only Audit Log',
    actionsHtml: auditChain.ok ? renderBadge(`Chain OK (${auditChain.count})`, 'ok') : renderBadge('Chain Broken', 'danger'),
    bodyHtml: `<div class="sov-table-wrap"><table class="sov-table"><thead><tr><th>Seq</th><th>Actor</th><th>Action</th><th>Target</th></tr></thead><tbody>${auditRows}</tbody></table></div>`,
  });
}

/** Renders the Self-Hosted Firm Server & RBAC page. */
export function renderFirmServerScreen(session: UiWorkspaceSession): string {
  const state = loadFirmServerState(session.dataDir);
  const body =
    state.mode === 'firm-server'
      ? [renderLoginCard(session, state), renderFirmMfaCards(session), renderSeatsCard(state), renderAuditCard(session.dataDir)].join('\n')
      : renderUpgradeCard();
  return [
    '<div><h1 class="sov-h1">Firm Server &amp; Access</h1><p class="sov-metric-sub">Zero-login Personal/Solo mode or opt-in Multi-Seat Firm Server with local scrypt auth, RBAC, and segregation of duties.</p></div>',
    body,
  ].join('\n');
}
