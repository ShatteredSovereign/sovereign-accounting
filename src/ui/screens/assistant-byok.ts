/**
 * Assistant-drawer Bring Your Own Key explainer and local key setup.
 * The raw key is never rendered back into the page.
 */
import { BYOK_HELP_TEXT } from '../../suite/byok-help.ts';
import type { ByokConfigView } from '../../suite/byok/config.ts';
import { escapeHtml, renderBadge } from '../design-system/index.ts';

const DRAWER_PROVIDERS: readonly (readonly [string, string])[] = [
  ['openai', 'OpenAI (ChatGPT)'],
  ['anthropic', 'Anthropic (Claude)'],
  ['xai', 'xAI (Grok)'],
  ['gemini', 'Google (Gemini)'],
];

function helpParagraphs(): string {
  return BYOK_HELP_TEXT.split('\n\n').map((p) => `<p class="sov-byok-help">${escapeHtml(p)}</p>`).join('');
}

function providerOptions(active: string): string {
  return DRAWER_PROVIDERS
    .map(([value, label]) => `<option value="${value}"${active === value ? ' selected' : ''}>${escapeHtml(label)}</option>`)
    .join('');
}

/** Status badge for the Assistant drawer: offline by default, key-saved when configured. */
export function renderAssistantByokBadge(cfg: ByokConfigView | null): string {
  if (cfg !== null && cfg.apiKeyConfigured) {
    return renderBadge('AI key saved on this computer', 'ok');
  }
  return renderBadge('Offline Assistant Ready · No AI key needed', 'ok');
}

/** Collapsible optional key setup for the Assistant drawer. */
export function renderAssistantByokSection(cfg: ByokConfigView | null): string {
  const active = cfg?.provider === 'deterministic' || cfg === null ? 'openai' : cfg.provider;
  const removeBtn = cfg?.apiKeyConfigured === true
    ? '<button type="button" class="sov-btn" data-testid="btn-remove-ai-key" data-action="remove-ai-key">Remove Key</button>'
    : '';
  return [
    `<div class="sov-byok-status sov-mb-sm" data-testid="ai-offline-badge">${renderAssistantByokBadge(cfg)}</div>`,
    '<div class="sov-byok-details" data-testid="ai-byok-details">',
    '<button type="button" class="sov-byok-summary" data-action="toggle-byok" data-testid="btn-toggle-byok" aria-expanded="false">Optional: Connect Your Own AI Key</button>',
    '<div class="sov-byok-panel"><div class="sov-byok-panel-inner">',
    helpParagraphs(),
    '<div class="sov-stack-sm sov-mt-sm">',
    `<label>AI company <select id="sov-drawer-byok-provider" data-testid="drawer-byok-provider" class="sov-select">${providerOptions(active)}</select></label>`,
    '<input id="sov-drawer-byok-key" data-testid="drawer-byok-key" type="password" class="sov-input" placeholder="Paste your key here" autocomplete="off"/>',
    '<label class="sov-row"><input id="sov-drawer-byok-ack" data-testid="drawer-byok-ack" type="checkbox"/> <span>I understand my questions will be sent to the AI company I picked, and I pay them directly.</span></label>',
    '<div class="sov-row">',
    '<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-save-ai-key" data-action="save-ai-key">Save Key</button>',
    removeBtn,
    '</div>',
    '<div id="sov-drawer-byok-status" data-testid="drawer-byok-status" class="sov-metric-sub" role="status"></div>',
    '</div>',
    '</div></div>',
    '</div>',
  ].join('');
}
