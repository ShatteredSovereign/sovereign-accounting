/**
 * Plain-English offline TOTP enrollment, printed recovery codes, and Partner local reset cards.
 */
import {
  loadFirmServerState,
  verifyFirmSession,
  type FirmServerState,
} from '../../firm-server/index.ts';
import { escapeHtml, renderBadge, renderCard } from '../design-system/index.ts';
import type { UiWorkspaceSession } from '../workspace-state.ts';

function signedInSeat(session: UiWorkspaceSession) {
  return session.activeFirmToken ? verifyFirmSession(session.dataDir, session.activeFirmToken) : null;
}

function renderTotpSetupCard(session: UiWorkspaceSession, state: FirmServerState): string {
  const seat = signedInSeat(session);
  if (seat === null) {
    return renderCard({
      title: 'Turn On 2-Step Verification (Offline TOTP)',
      bodyHtml:
        '<p class="sov-metric-sub">Sign in first. Then you can turn on offline authenticator-app codes with no cloud account.</p>',
    });
  }
  const enabled = seat.totpEnabled === true;
  const badge = enabled ? renderBadge('2-step verification is on', 'ok') : renderBadge('2-step verification is off', 'warn');
  const startControls = enabled
    ? '<p class="sov-metric-sub">2-step verification is on for this seat. A Partner can reset it from Partner Local Reset if the authenticator is lost.</p>'
    : [
        '<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-totp-begin" data-action="totp-begin">Turn On 2-Step Verification (Offline TOTP)</button>',
        '<div id="sov-totp-setup" data-testid="totp-setup-panel" class="sov-stack-sm sov-mt-sm" hidden>',
        '<p class="sov-metric-sub">Setup key (Base32): <code id="sov-totp-secret" data-testid="totp-secret"></code></p>',
        '<p class="sov-metric-sub">otpauth URI: <code id="sov-totp-uri" data-testid="totp-uri"></code></p>',
        '<p class="sov-metric-sub">Printed Recovery Codes (each works once). Save these now; they are not stored in plaintext.</p>',
        '<ol id="sov-recovery-codes" data-testid="recovery-codes"></ol>',
        '<button type="button" class="sov-btn" data-testid="btn-print-recovery" data-action="print-recovery-codes">Print / Save Recovery Codes</button>',
        '<input id="sov-totp-confirm" data-testid="totp-confirm-code" class="sov-input" inputmode="numeric" maxlength="6" placeholder="6-digit code from your authenticator"/>',
        '<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-totp-confirm" data-action="totp-confirm">Confirm and Turn On</button>',
        '</div>',
      ].join('');
  return renderCard({
    title: enabled ? '2-Step Verification (Offline TOTP)' : 'Turn On 2-Step Verification (Offline TOTP)',
    actionsHtml: badge,
    bodyHtml: [
      `<p class="sov-metric-sub">Works offline with Google Authenticator, Authy, 1Password, or Bitwarden. Firm: ${escapeHtml(state.firmName)}.</p>`,
      startControls,
      '<div id="sov-totp-status" data-testid="totp-status" class="sov-metric-sub sov-mt-sm" role="status"></div>',
    ].join(''),
  });
}

function partnerResetRows(state: FirmServerState): string {
  return state.seats
    .map(
      (s) =>
        `<option value="${escapeHtml(s.username)}">${escapeHtml(s.username)} (${escapeHtml(s.role)})</option>`,
    )
    .join('');
}

function renderPartnerResetCard(session: UiWorkspaceSession, state: FirmServerState): string {
  const seat = signedInSeat(session);
  if (seat === null || seat.role !== 'partner') {
    return renderCard({
      title: 'Partner Local Reset',
      bodyHtml:
        '<p class="sov-metric-sub">A Partner can reset a locked-out staff seat password or 2-step verification on this computer. No cloud server is used. The action is written to the Firm Audit Log.</p>',
    });
  }
  return renderCard({
    title: 'Partner Local Reset',
    bodyHtml: [
      '<p class="sov-metric-sub">Reset a staff seat locally if they lost their authenticator or password. A temporary password is shown once. Check the Firm Audit Log after the reset.</p>',
      '<div class="sov-stack-sm">',
      `<select id="sov-reset-user" data-testid="partner-reset-user" class="sov-select">${partnerResetRows(state)}</select>`,
      '<label><input id="sov-reset-totp" data-testid="partner-reset-totp" type="checkbox" checked/> Reset 2-step verification</label>',
      '<label><input id="sov-reset-pass" data-testid="partner-reset-pass" type="checkbox" checked/> Issue a temporary password</label>',
      '<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-partner-reset" data-action="partner-reset">Reset Staff Seat</button>',
      '</div>',
      '<div id="sov-partner-reset-status" data-testid="partner-reset-status" class="sov-metric-sub sov-mt-sm" role="status"></div>',
    ].join(''),
  });
}

/** Renders offline 2FA enrollment and Partner local-reset cards for Firm Server screens. */
export function renderFirmMfaCards(session: UiWorkspaceSession): string {
  const state = loadFirmServerState(session.dataDir);
  if (state.mode !== 'firm-server') return '';
  return [renderTotpSetupCard(session, state), renderPartnerResetCard(session, state)].join('\n');
}
