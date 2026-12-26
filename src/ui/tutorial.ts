/**
 * Full-Suite Replayable Interactive Onboarding Tutorial for Sovereign Accounting.
 * Covers Dashboard & Multi-Monitor Pop-Out, Ctrl+K Command Palette, 3-Layer Customization,
 * Drag-and-Drop Chat Filing & Global Intake Tray, One-Click Engagement Binder Export,
 * Ed25519 Sign-Off, and Inline Client ACLs.
 */
import { escapeHtml } from './design-system/index.ts';

/** Single step in the interactive Sovereign Accounting spotlight tour. */
export interface TutorialStep {
  readonly id: string;
  readonly targetSelector: string;
  readonly title: string;
  readonly body: string;
}

/** Ordered 7-step interactive onboarding tutorial steps. */
export const SOVEREIGN_TUTORIAL_STEPS: readonly [TutorialStep, ...TutorialStep[]] = [
  {
    id: 'dashboard-popout',
    targetSelector: '.sov-topbar',
    title: '1. Dashboard & Multi-Monitor Pop-Out',
    body: 'Everything runs 100% locally on 127.0.0.1 with zero telemetry. Open Reports to pop out P&L, Balance Sheet, or Trial Balance onto a second monitor with Follow or Lock sync.',
  },
  {
    id: 'command-palette',
    targetSelector: '[data-testid="btn-command-palette"]',
    title: '2. Ctrl+K Command Palette',
    body: 'Press Ctrl+K (or Cmd+K) anywhere to jump across clients, ledgers, custom reports, and modules without touching the mouse.',
  },
  {
    id: 'three-layer-customization',
    targetSelector: '[data-testid="select-density"]',
    title: '3. 3-Layer Customization',
    body: 'Switch Guided, Standard, or CPA density in the header. Firm defaults, personal accountant preferences, and per-client overrides merge deterministically.',
  },
  {
    id: 'drag-drop-intake',
    targetSelector: '[data-testid="btn-intake-tray"]',
    title: '4. Drag-and-Drop Chat Filing & Global Intake Tray',
    body: 'Drop email attachments or documents straight into the Global Intake Tray or Assistant Chat Drawer to file into the open client or route to any ACL-permitted client — automatically sanitized before any model sees them.',
  },
  {
    id: 'engagement-binder',
    targetSelector: '[data-testid="nav-reports"]',
    title: '5. One-Click Engagement Binder Export',
    body: 'Export complete Trial Balance, General Ledger, P&L, and Balance Sheet binders in Excel, CSV, and PDF presets with formula-injection protection and SHA-256 manifests.',
  },
  {
    id: 'ed25519-signoff',
    targetSelector: '[data-testid="nav-reports"]',
    title: '6. Ed25519 Cryptographic Sign-Off',
    body: 'Agents propose entries and code verifies invariants, while only humans sign off. Every period sign-off is Ed25519-signed and anchored in the hash-chained audit ledger.',
  },
  {
    id: 'inline-client-acls',
    targetSelector: '[data-testid="btn-acl-drawer"]',
    title: '7. Inline Client ACLs & Snooping Audit',
    body: 'Control Standard, Assigned-Only, and Partner-Only client permissions inline, approve 1-click access requests, and review workstation-attributed snooping alerts.',
  },
];

/** Renders the hidden-by-default interactive spotlight tutorial modal overlay. */
export function renderTutorialOverlayHtml(): string {
  const first = SOVEREIGN_TUTORIAL_STEPS[0];
  const total = String(SOVEREIGN_TUTORIAL_STEPS.length);
  return [
    '<div id="sov-tutorial-overlay" data-testid="tutorial-overlay" class="sov-tutorial-backdrop" role="dialog" aria-modal="true" aria-labelledby="sov-tutorial-title" hidden>',
    '<div class="sov-card sov-tutorial-card">',
    '<div class="sov-card-head">',
    `<span id="sov-tutorial-progress" data-testid="tutorial-progress" class="sov-badge sov-badge-accent">Step 1 of ${total}</span>`,
    '<button type="button" id="sov-tutorial-close" data-testid="btn-tutorial-close" class="sov-btn">Skip</button>',
    '</div>',
    `<h2 id="sov-tutorial-title" data-testid="tutorial-title" class="sov-h1">${escapeHtml(first.title)}</h2>`,
    `<p id="sov-tutorial-body" data-testid="tutorial-body" class="sov-metric-sub">${escapeHtml(first.body)}</p>`,
    '<div class="sov-row sov-mt-sm">',
    '<button type="button" id="sov-tutorial-prev" data-testid="btn-tutorial-prev" class="sov-btn" disabled>Back</button>',
    '<button type="button" id="sov-tutorial-next" data-testid="btn-tutorial-next" class="sov-btn sov-btn-primary">Next</button>',
    '</div>',
    '</div>',
    '</div>',
  ].join('');
}

export { renderAppSupportInfoPanel } from './support-info-panel.ts';
