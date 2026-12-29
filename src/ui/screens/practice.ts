/**
 * Flagship Dark/Light UI Screen: Practice & Busy Season (/practice).
 * Integrates:
 *  1. Busy-Season Deadline & Extension Tracker + Missing Documents Queue
 *  2. Portable Ed25519 Client E-Signature (Form 8879 & Engagement Letters)
 *  3. Encrypted Client Document Drop -> Global Intake Tray
 */
import { listPermittedDropTokens } from '../../intake/client-drop.ts';
import { listPermittedIntakeClients, type IntakeClientDescriptor } from '../../intake/tray.ts';
import {
  listPermittedDeadlines,
  listPermittedEsignEnvelopes,
  type ClientReturnDeadline,
  type EsignEnvelope,
} from '../../practice/index.ts';
import { activeSeatFromSession } from '../api-acl.ts';
import { escapeHtml, renderBadge, renderCard, renderMetricTile } from '../design-system/index.ts';
import { listWorkspaceClients, type UiWorkspaceSession } from '../workspace-state.ts';

function clientOptionsHtml(clients: readonly IntakeClientDescriptor[], activeId: string): string {
  return clients
    .map((c) => {
      const sel = c.clientId === activeId ? ' selected' : '';
      return `<option value="${escapeHtml(c.clientId)}"${sel}>${escapeHtml(c.name)}</option>`;
    })
    .join('');
}

function renderDeadlineSummary(
  deadlines: readonly ClientReturnDeadline[],
  envelopes: readonly EsignEnvelope[],
  activeTokens: number,
): string {
  const openDocs = deadlines.reduce(
    (sum, d) => sum + d.missingDocs.filter((m) => !m.received).length,
    0,
  );
  const extendedOrFiled = deadlines.filter((d) => d.status === 'extended' || d.status === 'filed').length;
  return [
    '<div class="sov-grid sov-grid-4">',
    renderMetricTile({ label: 'Tracked Returns', value: String(deadlines.length), subtitle: `${String(extendedOrFiled)} extended/filed`, tone: 'accent' }),
    renderMetricTile({ label: 'Open Missing Docs', value: String(openDocs), subtitle: 'Awaiting client upload', tone: openDocs > 0 ? 'warn' : 'ok' }),
    renderMetricTile({ label: 'Signed Envelopes', value: String(envelopes.length), subtitle: 'Ed25519 verified packets', tone: 'ok' }),
    renderMetricTile({ label: 'Active Drop Tokens', value: String(activeTokens), subtitle: 'SHA-256 hashed at rest', tone: 'neutral' }),
    '</div>',
  ].join('');
}

function renderDeadlinesCard(optsHtml: string, defaultYear: number): string {
  const body = [
    '<form id="sov-deadline-form" data-testid="practice-deadline-form" class="sov-grid sov-grid-3">',
    `<label>Client<br/><select class="sov-select sov-full" name="clientId" data-testid="dl-client">${optsHtml}</select></label>`,
    `<label>Tax Year<br/><input class="sov-input sov-full sov-num" name="taxYear" data-testid="dl-year" type="number" value="${String(defaultYear)}" min="2000" max="2100" required/></label>`,
    '<label>Return / Extension Form<br/><select class="sov-select sov-full" name="entityType" data-testid="dl-entity">' +
      '<option value="form_1040">Form 1040 (Ext: 4868)</option>' +
      '<option value="form_1120s">Form 1120-S (Ext: 7004)</option>' +
      '<option value="form_1065">Form 1065 (Ext: 7004)</option>' +
      '<option value="form_1120">Form 1120 (Ext: 7004)</option>' +
    '</select></label>',
    '<label>State Code<br/><input class="sov-input sov-full" name="stateCode" data-testid="dl-state" placeholder="LA" maxlength="2"/></label>',
    '<label>State Due Date<br/><input class="sov-input sov-full sov-num" name="stateDueDate" data-testid="dl-state-due" placeholder="2026-05-15"/></label>',
    '<div class="sov-row"><button type="submit" class="sov-btn sov-btn-primary" data-testid="dl-submit">Track Deadline</button></div>',
    '</form>',
    '<div id="sov-deadline-status" class="sov-metric-sub" role="status" data-testid="dl-status"></div>',
    '<div id="sov-deadlines-list" data-testid="dl-list" class="sov-stack"></div>',
  ].join('');
  return renderCard({
    id: 'sov-practice-deadlines',
    title: 'Busy-Season Deadlines, Extensions & Missing Docs Queue',
    actionsHtml: renderBadge('ACL-Gated', 'ok'),
    bodyHtml: '<p class="sov-metric-sub">Statutory 1040/1120/1120-S/1065 due dates, Form 4868/7004 extensions, and per-client missing document tracking.</p>' + body,
  });
}

function renderEsignCard(optsHtml: string, defaultYear: number): string {
  const body = [
    '<form id="sov-esign-form" data-testid="practice-esign-form" class="sov-grid sov-grid-3">',
    `<label>Client<br/><select class="sov-select sov-full" name="clientId" data-testid="esign-client">${optsHtml}</select></label>`,
    `<label>Tax Year<br/><input class="sov-input sov-full sov-num" name="taxYear" data-testid="esign-year" type="number" value="${String(defaultYear)}" min="2000" max="2100" required/></label>`,
    '<label>Document Kind<br/><select class="sov-select sov-full" name="documentKind" data-testid="esign-kind">' +
      '<option value="form_8879">Form 8879 (IRS e-file Auth)</option>' +
      '<option value="engagement_letter">CPA Engagement Letter</option>' +
    '</select></label>',
    '<label>Document Title<br/><input class="sov-input sov-full" name="documentTitle" data-testid="esign-title" value="TY 2025 Form 8879 e-file Authorization" required/></label>',
    '<label>Signer Full Name<br/><input class="sov-input sov-full" name="signerName" data-testid="esign-signer" placeholder="Jane Doe" required/></label>',
    '<label>Signer Role<br/><select class="sov-select sov-full" name="signerRole" data-testid="esign-role">' +
      '<option value="taxpayer">Taxpayer</option>' +
      '<option value="spouse">Spouse</option>' +
      '<option value="partner">Partner</option>' +
      '<option value="officer">Corporate Officer</option>' +
    '</select></label>',
    '<label class="sov-full">Canonical Document Text<br/><textarea class="sov-input sov-full" name="documentBody" data-testid="esign-body" rows="3" required>I authorize the ERO to enter my PIN and transmit the electronic return.</textarea></label>',
    '<label class="sov-full"><input type="checkbox" name="consentChecked" data-testid="esign-consent" value="1"/> I consent to sign electronically and attest this authorization is true and valid.</label>',
    '<div><button type="submit" class="sov-btn sov-btn-primary" data-testid="esign-submit">Sign with Ed25519</button></div>',
    '</form>',
    '<div id="sov-esign-status" class="sov-metric-sub" role="status" data-testid="esign-status"></div>',
    '<div id="sov-esign-list" data-testid="esign-list" class="sov-stack"></div>',
  ].join('');
  return renderCard({
    id: 'sov-practice-esign',
    title: 'Portable Client E-Signature (Form 8879 & Engagement Letters)',
    actionsHtml: renderBadge('Ed25519', 'accent'),
    bodyHtml: '<p class="sov-metric-sub">Zero SaaS lock-in, zero DPAPI. Canonical SHA-256 packet + Ed25519 cryptographic attestation &amp; tamper verification.</p>' + body,
  });
}

function renderClientDropCard(optsHtml: string): string {
  const body = [
    '<form id="sov-drop-token-form" data-testid="drop-token-form" class="sov-grid sov-grid-4">',
    `<label>Client<br/><select class="sov-select sov-full" name="clientId" data-testid="drop-client">${optsHtml}</select></label>`,
    '<label>Label<br/><input class="sov-input sov-full" name="label" data-testid="drop-label" value="Busy Season W-2 / K-1 Drop"/></label>',
    '<label>Expires (Hours)<br/><input class="sov-input sov-full sov-num" name="expiresInHours" data-testid="drop-ttl" type="number" value="72" min="1" max="720"/></label>',
    '<label>Max Uses<br/><input class="sov-input sov-full sov-num" name="maxUses" data-testid="drop-max-uses" type="number" value="1" min="1" max="100"/></label>',
    '<div><button type="submit" class="sov-btn sov-btn-primary" data-testid="drop-issue-btn">Create upload code</button></div>',
    '</form>',
    '<div id="sov-drop-token-output" class="sov-metric-sub sov-num" role="status" data-testid="drop-token-output"></div>',
    '<div id="sov-drop-tokens-list" data-testid="drop-tokens-list" class="sov-stack"></div>',
    '<hr class="sov-divider"/>',
    '<form id="sov-drop-submit-form" data-testid="drop-submit-form" class="sov-grid sov-grid-3">',
    '<label>Client upload code<br/><input class="sov-input sov-full" name="rawToken" data-testid="drop-raw-token" placeholder="Enter the client upload code" required/></label>',
    '<label>Filename<br/><input class="sov-input sov-full" name="filename" data-testid="drop-filename" placeholder="Enter a file name" required/></label>',
    '<label>Client Note<br/><input class="sov-input sov-full" name="note" data-testid="drop-note" placeholder="Uploaded W-2 summary"/></label>',
    '<label class="sov-full">Document Payload (sanitized &amp; AES-256-GCM encrypted at rest)<br/><textarea class="sov-input sov-full" name="contentText" data-testid="drop-content" rows="2" placeholder="Paste document content..."></textarea></label>',
    '<div><button type="submit" class="sov-btn sov-btn-primary" data-testid="drop-submit-btn">Encrypt &amp; Drop to Intake Tray</button></div>',
    '</form>',
    '<div id="sov-drop-submit-status" class="sov-metric-sub" role="status" data-testid="drop-submit-status"></div>',
  ].join('');
  return renderCard({
    id: 'sov-practice-drop',
    title: 'Encrypted Client Document Drop',
    actionsHtml: renderBadge('AES-256-GCM', 'ok'),
    bodyHtml: '<p class="sov-metric-sub">Time-limited SHA-256-hashed drop tokens, zero-LLM prompt-injection &amp; formula sanitization, AES-256-GCM encryption at rest, routed straight to the Global Intake Tray.</p>' + body,
  });
}

/** Renders the Practice & Busy Season workspace screen (/practice). */
export function renderPracticeScreen(session: UiWorkspaceSession): string {
  const seat = activeSeatFromSession(session);
  const ctx = session.contextBus.getState();
  const activeId = ctx.activeCompanyId || 'default';
  const defaultYear = ctx.taxYear || 2025;
  const discovered: IntakeClientDescriptor[] = listWorkspaceClients(session.rootDir).map((c) => ({
    clientId: c.client,
    name: c.name,
  }));
  if (!discovered.some((c) => c.clientId === activeId)) {
    discovered.unshift({ clientId: activeId, name: `Current (${activeId})` });
  }
  const permitted = listPermittedIntakeClients(session.dataDir, seat, discovered);
  const optsHtml = clientOptionsHtml(permitted, activeId);
  const deadlines = listPermittedDeadlines(session.dataDir, seat);
  const envelopes = listPermittedEsignEnvelopes(session.dataDir, seat);
  const activeTokens = listPermittedDropTokens(session.dataDir, seat).filter(
    (t) => !t.revoked && t.usedCount < t.maxUses,
  ).length;

  return [
    '<section class="sov-stack" data-testid="practice-screen">',
    '<div class="sov-page-head"><h1>Practice &amp; Busy Season</h1><p class="sov-metric-sub">Deadlines, Form 4868/7004 extensions, Missing Docs Queue, Portable Ed25519 E-Signature, and Encrypted Client Drop.</p></div>',
    renderDeadlineSummary(deadlines, envelopes, activeTokens),
    renderDeadlinesCard(optsHtml, defaultYear),
    renderEsignCard(optsHtml, defaultYear),
    renderClientDropCard(optsHtml),
    '</section>',
  ].join('');
}
