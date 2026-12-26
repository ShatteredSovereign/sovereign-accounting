/**
 * UI panel for 6-Provider Tiered BYOK Assistant Chat, Fail-Closed Spend Guardrails,
 * and Per-Client Pass-Through Cost Accounting (estimated vs provider-reported).
 */
import type { ByokServiceStateSnapshot, UsageRollup } from '../../suite/byok/index.ts';
import { escapeHtml, renderBadge, renderBanner, renderCard, renderDataTable } from '../design-system/index.ts';
import type { UiWorkspaceSession } from '../workspace-state.ts';

const CENT_DECIMALS = 4;
const USD_DECIMALS = 6;
const BADGE_DECIMALS = 2;
const PROVIDERS = ['deterministic', 'openai', 'openrouter', 'anthropic', 'xai', 'gemini', 'ollama'] as const;
const INTENTS: readonly (readonly [string, string])[] = [
  ['support-qa', 'Support-Desk Q&A (Tier 1 ceiling)'],
  ['ledger-lookup', 'Ledger Lookup (Tier 1 ceiling)'],
  ['categorization', 'Transaction Categorization (Tier 1-2)'],
  ['bulk-extraction', 'Bulk Document Extraction (Tier 2)'],
  ['reconciliation-analysis', 'Reconciliation Analysis (Tier 2-3)'],
  ['tax-research', 'Complex Tax / CPA Research (Tier 3)'],
];

function renderProviderSelect(active: string): string {
  const opts = PROVIDERS.map((p) => `<option value="${p}"${active === p ? ' selected' : ''}>${p}</option>`).join('');
  return `<label>Provider <select id="sov-byok-provider" data-testid="byok-provider-select" class="sov-select">${opts}</select></label>`;
}

function renderIntentSelect(): string {
  const opts = INTENTS.map(([v, label]) => `<option value="${v}">${escapeHtml(label)}</option>`).join('');
  return `<label>Task Intent <select id="sov-byok-intent" data-testid="byok-intent-select" class="sov-select">${opts}</select></label>`;
}

function renderConfigSection(snap: ByokServiceStateSnapshot): string {
  const cfg = snap.config;
  const b = snap.budget;
  const keyPlaceholder = cfg.apiKeyConfigured
    ? 'API key stored in session memory (enter new key to replace)'
    : 'BYOK API Key (kept in memory only, never saved to disk)';
  return [
    '<div class="sov-stack-sm sov-mt-sm">',
    renderProviderSelect(cfg.provider),
    `<input id="sov-byok-endpoint" data-testid="byok-endpoint-input" class="sov-input" placeholder="Endpoint URL (defaults to official provider URL)" value="${escapeHtml(cfg.endpointUrl)}"/>`,
    `<input id="sov-byok-apikey" data-testid="byok-apikey-input" type="password" class="sov-input" placeholder="${keyPlaceholder}"/>`,
    '<div class="sov-row">',
    `<label class="sov-flex-1">Session Cap (¢) <input id="sov-byok-session-cap" data-testid="byok-session-cap" type="number" min="0" step="1" class="sov-input" value="${b.sessionCapCents}"/></label>`,
    `<label class="sov-flex-1">Daily Cap (¢) <input id="sov-byok-daily-cap" data-testid="byok-daily-cap" type="number" min="0" step="1" class="sov-input" value="${b.dailyCapCents}"/></label>`,
    '</div>',
    `<label class="sov-row"><input id="sov-byok-7216-ack" data-testid="byok-7216-ack" type="checkbox"${cfg.irc7216Acknowledged ? ' checked' : ''}/> <span>I acknowledge IRC § 7216 rules for any remote cloud BYOK provider</span></label>`,
    '<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-save-byok-config" data-action="save-byok-config">Save BYOK Router &amp; Spend Caps</button>',
    '<div id="sov-byok-config-status" data-testid="byok-config-status" class="sov-metric-sub" role="status"></div>',
    '</div>',
  ].join('');
}

function renderChatSection(): string {
  return [
    '<div class="sov-stack-sm">',
    '<div class="sov-row">',
    renderIntentSelect(),
    '<input id="sov-byok-client-id" data-testid="byok-client-id" class="sov-input" placeholder="Client ID (e.g. acme-llc)" value="default"/>',
    '<input id="sov-byok-engagement-id" data-testid="byok-engagement-id" class="sov-input" placeholder="Engagement (e.g. 2026-bookkeeping)" value="2026-general"/>',
    '</div>',
    '<div class="sov-row">',
    '<input id="sov-byok-prompt" data-testid="byok-chat-prompt" class="sov-input sov-flex-1" placeholder="Ask about ledger status, net income, categorization, or extraction..."/>',
    '<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-byok-chat-send" data-action="byok-chat-send">Send</button>',
    '</div>',
    '<div id="sov-byok-chat-output" data-testid="byok-chat-output" class="sov-metric-sub" role="status"></div>',
    '</div>',
  ].join('');
}

function renderLedgerSection(rollups: readonly UsageRollup[], disclosure: string): string {
  const rows = rollups.map((r) => [
    { text: r.clientId },
    { text: r.engagementId },
    { text: String(r.callCount), numeric: true },
    { text: `${r.inputTokens} / ${r.outputTokens}`, numeric: true },
    { text: `${r.estimatedCostCents.toFixed(CENT_DECIMALS)}¢`, numeric: true },
    { text: `${r.providerReportedCostCents.toFixed(CENT_DECIMALS)}¢`, numeric: true },
    { text: '$' + r.totalCostUsd.toFixed(USD_DECIMALS), numeric: true },
  ]);
  const tableHtml =
    rows.length === 0
      ? '<p class="sov-metric-sub" data-testid="byok-ledger-empty">No BYOK usage recorded yet. Send a chat message below to track per-client token cost.</p>'
      : renderDataTable({
          columns: [
            { label: 'Client' },
            { label: 'Engagement' },
            { label: 'Calls', numeric: true },
            { label: 'In / Out Tokens', numeric: true },
            { label: 'Estimated (¢)', numeric: true },
            { label: 'Provider-Reported (¢)', numeric: true },
            { label: 'Total ($)', numeric: true },
          ],
          rows,
        });
  return [
    `<p class="sov-metric-sub" data-testid="byok-cost-disclosure"><strong>Disclosure:</strong> ${escapeHtml(disclosure)}</p>`,
    tableHtml,
    '<div class="sov-row sov-mt-sm">',
    '<a class="sov-btn" data-testid="link-byok-export-json" href="/api/byok/export?format=json" target="_blank" rel="noopener">Export Pass-Through JSON</a>',
    '<a class="sov-btn" data-testid="link-byok-export-csv" href="/api/byok/export?format=csv" target="_blank" rel="noopener">Export Pass-Through CSV</a>',
    '</div>',
  ].join('');
}

/** Renders the Tiered 6-Provider BYOK Assistant Chat & Client Pass-Through Cost Ledger card. */
export function renderByokChatAndCostCard(session: UiWorkspaceSession): string {
  const snap = session.byokService.getStateSnapshot();
  const cfg = snap.config;
  const b = snap.budget;
  const warningHtml = cfg.irc7216.requiresWarning
    ? renderBanner({ tone: 'warn', message: cfg.irc7216.message })
    : `<p class="sov-metric-sub">${escapeHtml(cfg.irc7216.message)}</p>`;
  return renderCard({
    title: '6-Provider BYOK Assistant Chat & Client Pass-Through Cost Ledger',
    actionsHtml: [
      renderBadge(cfg.provider.toUpperCase(), cfg.irc7216.requiresWarning ? 'warn' : 'ok'),
      renderBadge(`Session: ${b.sessionSpentCents.toFixed(BADGE_DECIMALS)}¢ / ${b.sessionCapCents}¢`, 'neutral'),
    ].join(' '),
    bodyHtml: [
      '<div data-testid="byok-chat-panel">',
      warningHtml,
      renderConfigSection(snap),
      '<hr class="sov-divider"/>',
      renderChatSection(),
      '<hr class="sov-divider"/>',
      renderLedgerSection(snap.rollups, snap.disclosure),
      '</div>',
    ].join(''),
  });
}
