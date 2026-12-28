/**
 * Settings Suite cards (AI Settings + IRC § 7216 warning, Manual Check for Updates,
 * Opt-In Redacted Feedback, Star on GitHub), First-Run Terms Clickwrap Modal, and AI Chat Drawer.
 */
import { BUNDLED_TERMS_TEXT, TERMS_ENTITY, TERMS_VERSION, checkTermsStatus } from '../../compliance/index.ts';
import { loadAiSettings } from '../../suite/ai-settings.ts';
import { escapeHtml, renderBadge, renderBanner, renderCard, renderModalDrawer } from '../design-system/index.ts';
import type { UiWorkspaceSession } from '../workspace-state.ts';
import { renderByokChatAndCostCard } from './byok-chat-card.ts';
import { buildPermittedClientOptionsHtml } from './intake-tray-drawer.ts';
import { renderPrinterCalibrationCard } from './printer-calibration-card.ts';
import { renderAssistantByokSection } from './assistant-byok.ts';

const REPO_URL = 'https://github.com/ShatteredSovereign/sovereign-accounting';

/** Renders the optional AI Settings panel with live IRC § 7216 cloud BYOK warning. */
export function renderAiSettingsCard(session: UiWorkspaceSession): string {
  const ai = loadAiSettings(session.dataDir);
  const providers = ['deterministic', 'ollama', 'openai-compatible', 'anthropic', 'gemini'] as const;
  const opts = providers
    .map((p) => `<option value="${p}"${ai.provider === p ? ' selected' : ''}>${p}</option>`)
    .join('');
  const warningHtml = ai.irc7216.requiresWarning
    ? renderBanner({ tone: 'warn', message: ai.irc7216.message })
    : `<p class="sov-metric-sub">${escapeHtml(ai.irc7216.message)}</p>`;

  return renderCard({
    title: 'Optional AI Assistant & BYOK Settings (100% Deterministic Without AI)',
    actionsHtml: renderBadge(ai.provider.toUpperCase(), ai.irc7216.requiresWarning ? 'warn' : 'ok'),
    bodyHtml: [
      warningHtml,
      '<div class="sov-stack-sm sov-mt-sm">',
      `<label>Provider <select id="sov-ai-provider" data-testid="ai-provider-select" class="sov-select">${opts}</select></label>`,
      `<input id="sov-ai-endpoint" data-testid="ai-endpoint-input" class="sov-input" placeholder="Endpoint URL (e.g. http://127.0.0.1:11434 or https://api.example.com/v1)" value="${escapeHtml(ai.endpointUrl)}"/>`,
      `<input id="sov-ai-model" data-testid="ai-model-input" class="sov-input" placeholder="Model name (optional)" value="${escapeHtml(ai.model)}"/>`,
      `<label class="sov-row"><input id="sov-ai-7216-ack" data-testid="ai-7216-ack" type="checkbox"${ai.irc7216Acknowledged ? ' checked' : ''}/> <span>I understand IRC § 7216 disclosure rules for any remote cloud BYOK endpoint</span></label>`,
      '<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-save-ai-settings" data-action="save-ai-settings">Save AI Settings</button>',
      '</div>',
      '<div id="sov-ai-settings-status" data-testid="ai-settings-status" class="sov-metric-sub sov-mt-sm" role="status"></div>',
    ].join(''),
  });
}

/** Renders the Manual Update Check, Opt-In Redacted Feedback, and Star on GitHub card. */
export function renderUpdatesAndFeedbackCard(session: UiWorkspaceSession): string {
  const terms = checkTermsStatus(session.dataDir);
  return renderCard({
    title: 'Updates, Feedback & Community (Zero Background Telemetry)',
    actionsHtml: renderBadge(`Terms ${TERMS_VERSION}`, terms.accepted ? 'ok' : 'warn'),
    bodyHtml: [
      '<p class="sov-metric-sub">Sovereign Accounting makes zero background network calls. Check for Updates runs only when you click the button.</p>',
      '<div class="sov-row sov-mb-sm">',
      '<button type="button" class="sov-btn" data-testid="btn-check-updates" data-action="check-updates">Check for Updates</button>',
      '<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-apply-update" data-action="apply-update" hidden>Download &amp; Install Update</button>',
      '<a class="sov-btn" data-testid="link-download-update" href="#" target="_blank" rel="noopener noreferrer" hidden>Direct download</a>',
      `<a class="sov-btn sov-btn-primary" data-testid="link-star-github" href="${REPO_URL}" target="_blank" rel="noopener noreferrer">★ Star on GitHub</a>`,
      '</div>',
      '<div id="sov-update-status" data-testid="update-status" class="sov-metric-sub sov-mb-sm" role="status"></div>',
      '<div data-testid="feedback-panel" class="sov-stack-sm">',
      '<select id="sov-feedback-kind" data-testid="feedback-kind" class="sov-select"><option value="bug">Bug Report</option><option value="feature">Feature Request</option><option value="general">General Feedback</option></select>',
      '<input id="sov-feedback-title" data-testid="feedback-title" class="sov-input" placeholder="Short summary (paths & secrets are redacted locally)"/>',
      '<textarea id="sov-feedback-details" data-testid="feedback-details" class="sov-input" rows="4" placeholder="Details / Description"></textarea>',
      '<input id="sov-feedback-email" data-testid="feedback-email" class="sov-input" type="email" placeholder="Your Email (for reply, optional)"/>',
      '<div class="sov-row">',
      '<button type="button" class="sov-btn" data-testid="btn-preview-feedback" data-action="preview-feedback">Prepare Redacted Feedback Bundle</button>',
      '<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-send-feedback" data-action="send-feedback">Send to Support</button>',
      '</div>',
      '<div id="sov-feedback-status" data-testid="feedback-status" class="sov-metric-sub" role="status"></div>',
      '</div>',
    ].join(''),
  });
}

/** Renders the blocking First-Run / Re-Acceptance Terms of Use Clickwrap Modal when required. */
export function renderTermsModalHtml(session: UiWorkspaceSession): string {
  const status = checkTermsStatus(session.dataDir);
  if (status.accepted) return '';
  const reasonLabel =
    status.reason === 'terms-hash-changed'
      ? 'Terms of Use have changed since your last acceptance — please review and re-accept.'
      : `Review and accept the ${TERMS_ENTITY} Terms of Use (${TERMS_VERSION}) to unlock your local workspace.`;

  return [
    '<div id="sov-terms-modal" data-testid="terms-modal" class="sov-terms-backdrop">',
    '<div class="sov-card sov-terms-dialog">',
    `<h2 class="sov-h2">Terms of Use — ${escapeHtml(TERMS_ENTITY)} (${escapeHtml(TERMS_VERSION)})</h2>`,
    `<p class="sov-metric-sub">${escapeHtml(reasonLabel)}</p>`,
    `<pre class="sov-terms-pre">${escapeHtml(BUNDLED_TERMS_TEXT)}</pre>`,
    '<div class="sov-stack-sm sov-mt-sm">',
    '<input id="sov-terms-name" data-testid="terms-accepted-by" class="sov-input" placeholder="Your Full Name or CPA Name" value="Local User"/>',
    '<input id="sov-terms-firm" data-testid="terms-firm-name" class="sov-input" placeholder="Firm / Business Name (optional)"/>',
    '<label class="sov-row"><input id="sov-terms-agree" data-testid="terms-accept-checkbox" type="checkbox"/> <span>I have read and agree to the Terms of Use, $0 liability cap, and verification responsibility.</span></label>',
    '<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-accept-terms" data-action="accept-terms">Accept Terms &amp; Continue</button>',
    '<div id="sov-terms-status" data-testid="terms-status" class="sov-metric-sub" role="status"></div>',
    '</div></div></div>',
  ].join('');
}

function renderAiChatFilingHtml(clientOpts: string): string {
  return [
    '<hr/>',
    '<div class="sov-stack-sm sov-mt-sm">',
    '<strong>Drag-and-Drop Chat Filing (ACL-Gated)</strong>',
    `<label class="sov-metric-sub">File to Client <select id="sov-chat-file-client" data-testid="chat-file-client" class="sov-select">${clientOpts}</select></label>`,
    '<div id="sov-chat-dropzone" data-testid="chat-dropzone" class="sov-dropzone" tabindex="0" role="region" aria-label="Chat Filing Dropzone">',
    'Drop email attachment or document here, or <label class="sov-btn" for="sov-chat-file-input">Browse</label>',
    '<input id="sov-chat-file-input" data-testid="chat-file-input" type="file" hidden/>',
    '</div>',
    '<div id="sov-chat-file-status" data-testid="chat-file-status" class="sov-metric-sub" role="status"></div>',
    '</div>',
  ].join('');
}

/** Renders the optional Tool-Driving AI Chat Drawer (100% deterministic offline by default). */
export function renderAiChatDrawerHtml(session?: UiWorkspaceSession): string {
  const clientOpts = session ? buildPermittedClientOptionsHtml(session) : '<option value="default">Current (default)</option>';
  const byokCfg = session ? session.byokService.getConfig() : null;
  const chatKey = session?.contextBus.getState().activeCompanyId || session?.contextBus.getState().activeCompanyName || 'default';
  return renderModalDrawer({
    id: 'sov-ai-drawer',
    className: 'sov-ai-drawer',
    title: 'Built-in Quick Lookups · Optional AI Key (BYOK)',
    bodyHtml: [
      '<div class="sov-ai-drawer-body" data-testid="ai-drawer-body">',
      renderAssistantByokSection(byokCfg),
      '<p class="sov-metric-sub">Ask about cash, net income, what needs review, or trial balance. Those answers work offline. A key is optional.</p>',
      '<div class="sov-row sov-guide-prompts" data-testid="ai-starter-prompts">',
      '<button type="button" class="sov-btn" data-testid="ai-starter-cash" data-action="ai-starter-prompt" data-prompt="What is my cash balance?">What is my cash balance?</button>',
      '<button type="button" class="sov-btn" data-testid="ai-starter-income" data-action="ai-starter-prompt" data-prompt="Show net income">Show net income</button>',
      '<button type="button" class="sov-btn" data-testid="ai-starter-review" data-action="ai-starter-prompt" data-prompt="What needs my review?">What needs my review?</button>',
      '</div>',
      `<div id="sov-ai-chat-history" data-testid="ai-chat-history" class="sov-chat-history sov-mt-sm" role="log" aria-live="polite" data-chat-key="${escapeHtml(chatKey)}"></div>`,
      renderAiChatFilingHtml(clientOpts),
      '</div>',
      '<div class="sov-ai-drawer-composer" data-testid="ai-drawer-composer">',
      '<div class="sov-row">',
      '<input id="sov-ai-chat-input" data-testid="ai-chat-input" class="sov-input sov-flex-1" placeholder="e.g. Show net income or list modules"/>',
      '<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-ai-chat-send" data-action="ai-chat-send">Send</button>',
      '</div>',
      '<div id="sov-ai-chat-output" data-testid="ai-chat-output" class="sov-metric-sub sov-mt-sm" role="status"></div>',
      '</div>',
    ].join(''),
  });
}

/** Renders the Backup & Settings screen (including portable bundle + view density controls). */
export function renderSettingsScreen(session: UiWorkspaceSession): string {
  const densityCard = renderCard({
    title: 'Workspace Mode & View Density',
    bodyHtml: [
      `<p class="sov-metric-sub">Current entity tier: <strong>${escapeHtml(session.activeTier)}</strong> | Active view density: <strong>${escapeHtml(session.viewDensity)}</strong></p>`,
      '<p class="sov-metric-sub">Switch between Guided (plain-English helpers), Standard (clean modern ledger), and CPA (full firm workstation) anytime from the top bar.</p>',
      '<div class="sov-row">',
      '<a class="sov-btn" data-testid="btn-new-books" href="/setup">Create New Books</a>',
      '<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-settings-bundle" data-action="create-bundle">Create Local Backup Bundle</button>',
      '</div>',
      '<div id="sov-bundle-status" data-testid="bundle-status" class="sov-metric-sub sov-mt-sm" role="status"></div>',
    ].join(''),
  });
  return [
    '<div><h1 class="sov-h1">Backup &amp; Settings</h1></div>',
    densityCard,
    renderByokChatAndCostCard(session),
    renderPrinterCalibrationCard(session),
    renderAiSettingsCard(session),
    renderUpdatesAndFeedbackCard(session),
  ].join('\n');
}
