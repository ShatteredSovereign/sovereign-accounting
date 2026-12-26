/**
 * /firm UI card for Portable Ed25519 Preparer Cryptographic Sign-Off (Full-Charge Bookkeeping + Tax).
 */
import { join, resolve } from 'node:path';
import { VALID_MILESTONE_TYPES, loadSignOffLedger, verifySignOffChain, type SignOffLedger } from '../../signing/index.ts';
import { escapeHtml, renderBadge, renderCard, renderDataTable } from '../design-system/index.ts';
import type { UiWorkspaceSession } from '../workspace-state.ts';

function renderSignOffTable(ledger: SignOffLedger): string {
  return renderDataTable({
    columns: [
      { label: 'Record ID' },
      { label: 'Milestone' },
      { label: 'Client' },
      { label: 'Target' },
      { label: 'Preparer' },
      { label: 'Hash (prefix)' },
    ],
    rows: ledger.records.slice(-6).reverse().map((r) => [
      { text: r.recordId.slice(0, 12) },
      { text: r.milestoneType },
      { text: r.clientUuid ?? '—' },
      { text: r.note ?? r.period ?? '—' },
      { text: r.preparerName },
      { text: r.recordHash.slice(0, 14) },
    ]),
    emptyMessage: 'No cryptographic sign-offs recorded yet. Generate a portable Ed25519 key below.',
  });
}

function renderSignOffControls(): string {
  const milestoneOptions = [...VALID_MILESTONE_TYPES]
    .map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`)
    .join('');
  return [
    '<div class="sov-row sov-mt-sm">',
    '<input id="sov-sign-preparer" data-testid="sign-preparer-input" class="sov-input" placeholder="Preparer ID (e.g. cpa-jane)" value="owner" />',
    '<input id="sov-sign-passphrase" data-testid="sign-passphrase-input" type="password" class="sov-input" placeholder="Key passphrase (min 10 chars)" />',
    '<button type="button" class="sov-btn" data-testid="btn-sign-keygen" data-action="sign-keygen">Generate Key</button>',
    '</div>',
    '<div class="sov-row sov-mt-sm">',
    `<select id="sov-sign-milestone" data-testid="sign-milestone-select" class="sov-select">${milestoneOptions}</select>`,
    '<input id="sov-sign-client" data-testid="sign-client-input" class="sov-input" placeholder="Client ID" value="default-client" />',
    '<input id="sov-sign-target" data-testid="sign-target-input" class="sov-input" placeholder="Target (e.g. 2026-Q4 Period Close)" value="2026-Q4 Period Close" />',
    '<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-sign-record" data-action="sign-record">Record Sign-Off</button>',
    '<button type="button" class="sov-btn" data-testid="btn-sign-verify" data-action="sign-verify">Verify Chain</button>',
    '</div>',
    '<div id="sov-sign-status" data-testid="sign-status" class="sov-metric-sub sov-mt-sm" role="status"></div>',
  ].join('');
}

/** Renders the Preparer Cryptographic Sign-Off card on /firm. */
export function renderSigningCard(session: UiWorkspaceSession): string {
  const ledger = loadSignOffLedger(join(resolve(session.dataDir), 'signoff-ledger.json'));
  const check = verifySignOffChain(ledger);
  const badge = renderBadge(check.valid ? 'Chain Verified' : 'Chain Invalid', check.valid ? 'ok' : 'danger');
  return `<div data-testid="preparer-signoff-card">${renderCard({
    title: `Portable Ed25519 Preparer Sign-Off (${String(ledger.keys.length)} keys · ${String(ledger.records.length)} records)`,
    actionsHtml: `${badge} <a class="sov-btn" href="/onboarding" data-testid="link-firm-onboarding">Guided Onboarding</a>`,
    bodyHtml: [
      '<p class="sov-metric-sub">Zero DPAPI / zero hardware lock-in. Passphrase-encrypted Ed25519 keyfiles + append-only SHA-256 hash-chained ledger shared with Sovereign Tax Prep.</p>',
      renderSignOffTable(ledger),
      renderSignOffControls(),
    ].join(''),
  })}</div>`;
}
