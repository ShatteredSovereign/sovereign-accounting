/**
 * /onboarding UI screen: 5-step Guided Onboarding, Read-Only Legacy Archive Mapping,
 * and Mandatory IRC §7216 Cloud-AI Archive Consent Gate.
 */
import { resolve } from 'node:path';
import { getBusinessPreset, listBusinessPresets, loadOnboardingState } from '../../onboarding/index.ts';
import { escapeHtml, renderBadge, renderCard, renderDataTable } from '../design-system/index.ts';
import type { UiWorkspaceSession } from '../workspace-state.ts';

function renderPresetStep(currentPresetId: string): string {
  const options = listBusinessPresets()
    .map((p) => `<option value="${escapeHtml(p.id)}"${p.id === currentPresetId ? ' selected' : ''}>${escapeHtml(p.label)} — ${escapeHtml(p.entityLabel)}</option>`)
    .join('');
  const active = getBusinessPreset(currentPresetId);
  return renderCard({
    title: 'Step 1: Business-Type Preset',
    bodyHtml: [
      `<p class="sov-metric-sub">${escapeHtml(active.description)} Recommended modules: ${escapeHtml(active.recommendedModules.map((m) => MODULE_NAMES.get(m) ?? m).join(', '))}.</p>`,
      '<div class="sov-row sov-mt-sm">',
      `<select id="sov-onb-preset" data-testid="onb-preset-select" class="sov-select">${options}</select>`,
      '<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-onb-save-preset" data-action="onb-save">Save Onboarding Settings</button>',
      '</div>',
    ].join(''),
  });
}

const MODULE_NAMES = new Map([
  ['tax-export', 'Tax Export'], ['tax-prep', 'Tax Prep'],
  ['time-billing', 'Time & Billing'], ['local-payroll', 'Payroll'],
]);

function renderStorageAndSigningSteps(dataDir: string, backupDir: string, signingKeyId: string): string {
  const storageCard = renderCard({
    title: 'Step 2: Data folder and nightly backups',
    bodyHtml: [
      `<p class="sov-metric-sub">Your data folder: ${escapeHtml(resolve(dataDir))}. Copy this folder to a new computer to restore your data.</p>`,
      '<div class="sov-row sov-mt-sm">',
      `<input id="sov-onb-backup-dir" data-testid="onb-backup-dir-input" class="sov-input" placeholder="Nightly backup folder path" value="${escapeHtml(backupDir)}" />`,
      '<button type="button" class="sov-btn" data-testid="btn-onb-test-snapshot" data-action="create-snapshot">Test Snapshot</button>',
      '</div>',
      '<div id="sov-snapshot-status" data-testid="onb-snapshot-status" class="sov-metric-sub sov-mt-sm" role="status"></div>',
    ].join(''),
  });
  const signingCard = renderCard({
    title: 'Step 3: Optional preparer signing key',
    bodyHtml: [
      `<p class="sov-metric-sub">Signing key ID: ${escapeHtml(signingKeyId || 'Not configured (optional)')}. Manage signing keys and approvals in <a href="/firm">Firm settings</a>.</p>`,
      '<div class="sov-row sov-mt-sm">',
      `<input id="sov-onb-signing-key" data-testid="onb-signing-key-input" class="sov-input" placeholder="Optional signing key name" value="${escapeHtml(signingKeyId)}" />`,
      '<button type="button" class="sov-btn" data-testid="btn-onb-skip-key" data-action="onb-skip-key">Skip For Now</button>',
      '</div>',
    ].join(''),
  });
  return `${storageCard}\n${signingCard}`;
}

function renderArchiveStep(mapping: ReturnType<typeof loadOnboardingState>['archiveMapping']): string {
  const archiveSummary = mapping === undefined
    ? 'No previous client folders have been added yet. Scanning does not change any files and does not follow folder shortcuts.'
    : `Mapped ${mapping.archiveRootDir} (read-only): ${String(mapping.matchedFolders.length)} matched, ${String(mapping.ambiguousFolders.length)} ambiguous, ${String(mapping.unmatchedFolders.length)} unmatched.`;
  return renderCard({
    title: 'Step 4: Read-Only Legacy Client / Job Archive Mapping',
    bodyHtml: [
      `<p class="sov-metric-sub">${escapeHtml(archiveSummary)}</p>`,
      '<div class="sov-row sov-mt-sm">',
      `<input id="sov-onb-archive-dir" data-testid="onb-archive-dir-input" class="sov-input" placeholder="Location of your previous client folders" value="${escapeHtml(mapping?.archiveRootDir ?? '')}" />`,
      '<input id="sov-onb-archive-pattern" data-testid="onb-archive-pattern-input" class="sov-input" placeholder="Optional pattern for finding client numbers" />',
      '<button type="button" class="sov-btn" data-testid="btn-onb-map-archive" data-action="onb-map-archive">Scan Read-Only</button>',
      '</div>',
      '<div id="sov-onb-archive-status" data-testid="onb-archive-status" class="sov-metric-sub sov-mt-sm" role="status"></div>',
    ].join(''),
  });
}

function renderSection7216Step(state: ReturnType<typeof loadOnboardingState>): string {
  const consentsTable = renderDataTable({
    columns: [{ label: 'Client UUID' }, { label: 'Cloud Provider' }, { label: 'Downstream' }, { label: 'Granted By' }, { label: 'Status' }],
    rows: state.consents.slice(-8).reverse().map((c) => [
      { text: c.clientUuid },
      { text: c.provider },
      { text: c.downstreamProvider ?? '—' },
      { text: c.grantedBy },
      { text: c.revokedAt ? `Revoked (${c.revokedAt})` : c.expiresAt ? `Active until ${c.expiresAt}` : 'Active' },
    ]),
    emptyMessage: 'No per-client cloud AI §7216 consents recorded. Cloud BYOK AI is blocked fail-closed on all client archives.',
  });
  const badge = renderBadge(state.section7216Acknowledged ? '§7216 Acknowledged' : '§7216 Required', state.section7216Acknowledged ? 'ok' : 'warn');
  return renderCard({
    title: 'Step 5: Mandatory IRC §7216 Disclosure & Cloud-AI Archive Gate',
    actionsHtml: badge,
    bodyHtml: [
      '<p class="sov-metric-sub"><strong>IRC §7216 Warning:</strong> Do not share any client files with an online AI service (OpenAI, Anthropic, xAI, Google, OpenRouter) unless that client has given written consent under §7216. An assistant that works entirely offline on this computer can always be used.</p>',
      '<div class="sov-row sov-mt-sm"><button type="button" class="sov-btn sov-btn-primary" data-testid="btn-onb-ack-7216" data-action="onb-ack-7216">Acknowledge IRC §7216 Disclosure</button></div>',
      consentsTable,
      '<div class="sov-row sov-mt-sm">',
      '<input id="sov-7216-client" data-testid="7216-client-input" class="sov-input" placeholder="Client UUID" value="client-001" />',
      '<select id="sov-7216-provider" data-testid="7216-provider-select" class="sov-select"><option value="ollama">ollama (local)</option><option value="openai">openai</option><option value="anthropic">anthropic</option><option value="xai">xai</option><option value="google">google</option><option value="openrouter">openrouter</option></select>',
      '<input id="sov-7216-downstream" data-testid="7216-downstream-input" class="sov-input" placeholder="Downstream (required for openrouter)" />',
      '<button type="button" class="sov-btn" data-testid="btn-7216-grant" data-action="onb-grant-consent">Grant §7216 Consent</button>',
      '<button type="button" class="sov-btn" data-testid="btn-7216-check" data-action="onb-check-ai">Test AI Access Gate</button>',
      '</div>',
      '<div id="sov-7216-status" data-testid="7216-status" class="sov-metric-sub sov-mt-sm" role="status"></div>',
    ].join(''),
  });
}

/** Renders the 5-step Guided Onboarding & IRC §7216 Gate screen at `/onboarding`. */
export function renderOnboardingScreen(session: UiWorkspaceSession): string {
  const state = loadOnboardingState(session.dataDir);
  return [
    `<div data-testid="onboarding-screen"><h1 class="sov-h1">Guided Setup &amp; Client Privacy</h1><p class="sov-metric-sub">Your setup is saved on this computer · Completed steps: ${String(state.completedSteps.length)} · <a href="/help">Help guides</a></p></div>`,
    renderPresetStep(state.presetId),
    renderStorageAndSigningSteps(session.dataDir, state.backupDir ?? '', state.signingKeyId ?? ''),
    renderArchiveStep(state.archiveMapping),
    renderSection7216Step(state),
    '<div id="sov-onb-status" data-testid="onb-status" class="sov-metric-sub sov-mt-sm" role="status"></div>',
  ].join('\n');
}
