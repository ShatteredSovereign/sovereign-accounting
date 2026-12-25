/**
 * QuickBooks-style UI-first workspace shell renderer for `sa ui`.
 * Uses the standalone Sovereign UI Design System (`./design-system/`) with Crown emblem.
 */
import { Books } from '../core/books.ts';
import type { EngagementSummary } from '../firm/portfolio.ts';
import { listCoaTemplates, type WorkspaceTier } from '../templates/coa-templates.ts';
import {
  SOVEREIGN_SHORTCUTS,
  escapeHtml,
  renderAppShell,
  renderBadge,
  renderBanner,
  renderCard,
  renderLeftNav,
  renderMetricTile,
  renderModalDrawer,
  renderShortcutBar,
  renderTabs,
  renderTopBar,
  renderWizardStep,
  type LeftNavItem,
} from './design-system/index.ts';
import { listWorkspaceClients, type UiWorkspaceSession } from './workspace-state.ts';

/** Supported UI workspace routes. */
export type UiRouteId = 'home' | 'setup' | 'transactions' | 'reconcile' | 'arap' | 'reports' | 'firm' | 'settings';

function buildSimpleNavItems(active: UiRouteId, tier: WorkspaceTier, badge?: string): readonly LeftNavItem[] {
  const items: LeftNavItem[] = [
    { id: 'home', label: 'Home', href: '/', active: active === 'home', group: 'Your Books' },
    {
      id: 'transactions',
      label: 'Money In & Out',
      href: '/transactions',
      active: active === 'transactions',
      ...(badge === undefined ? {} : { badge }),
      group: 'Your Books',
    },
    { id: 'reconcile', label: 'Bank Check-Up', href: '/reconcile', active: active === 'reconcile', group: 'Your Books' },
  ];
  if (tier === 'business') {
    items.push({ id: 'arap', label: 'Invoices & Bills', href: '/arap', active: active === 'arap', group: 'Your Books' });
  }
  items.push(
    { id: 'reports', label: 'Reports & Tax Packet', href: '/reports', active: active === 'reports', group: 'Tax & Safety' },
    { id: 'settings', label: 'Backup & Settings', href: '/settings', active: active === 'settings', group: 'Tax & Safety' },
  );
  return items;
}

function buildNavItems(active: UiRouteId, tier: WorkspaceTier, openProposals: number): readonly LeftNavItem[] {
  const badge = openProposals > 0 ? String(openProposals) : undefined;
  if (tier !== 'firm') return buildSimpleNavItems(active, tier, badge);
  return [
    { id: 'home', label: 'Home', href: '/', active: active === 'home', group: 'Workspace' },
    {
      id: 'transactions',
      label: 'Transactions & Queue',
      href: '/transactions',
      active: active === 'transactions',
      ...(badge === undefined ? {} : { badge }),
      group: 'Workspace',
    },
    { id: 'reconcile', label: 'Bank Reconciliation', href: '/reconcile', active: active === 'reconcile', group: 'Workspace' },
    { id: 'arap', label: 'Invoices, Bills & 1099', href: '/arap', active: active === 'arap', group: 'Workspace' },
    { id: 'reports', label: 'Reports & 6-Col TB', href: '/reports', active: active === 'reports', group: 'CPA Reporting' },
    { id: 'firm', label: 'Firm Binder & SALY', href: '/firm', active: active === 'firm', group: 'CPA Reporting' },
    { id: 'settings', label: 'Backup & Settings', href: '/settings', active: active === 'settings', group: 'System' },
    { id: 'setup', label: 'New Client Books', href: '/setup', active: active === 'setup', group: 'System' },
  ];
}

function renderClientSwitcher(clients: readonly EngagementSummary[], activePath: string | null): string {
  if (clients.length === 0) return '';
  const options = clients
    .map((c) => {
      const sel = c.booksPath === activePath ? ' selected' : '';
      return `<option value="${escapeHtml(c.client)}"${sel}>${escapeHtml(c.name)}</option>`;
    })
    .join('');
  return `<select id="sov-client-switcher" data-testid="client-switcher" class="sov-select" aria-label="Switch client books">${options}</select>`;
}

function renderSetupWizardHtml(): string {
  const templateOpts = listCoaTemplates()
    .map((t) => `<option value="${escapeHtml(t.id)}">${escapeHtml(t.label)} (${escapeHtml(t.tier)})</option>`)
    .join('');
  const formBody = [
    '<form id="sov-setup-form" data-testid="setup-form" style="display:flex;flex-direction:column;gap:12px;max-width:520px">',
    '<label><strong>1. How are you using Sovereign Accounting?</strong><br/>',
    '<select class="sov-select" name="tier" data-testid="setup-tier" style="width:100%;margin-top:4px">',
    '<option value="personal">Personal Finances &amp; Tax Readiness</option>',
    '<option value="business" selected>Solo / Small Business Books</option>',
    '<option value="firm">Multi-Client Accounting Firm</option>',
    '</select></label>',
    '<label><strong>2. Name your books or client entity</strong><br/>',
    '<input class="sov-input" name="name" data-testid="setup-name" placeholder="e.g. Bayou Craft LLC" required style="width:100%;margin-top:4px"/></label>',
    '<label><strong>3. Chart of Accounts template</strong><br/>',
    `<select class="sov-select" name="templateId" data-testid="setup-template" style="width:100%;margin-top:4px">${templateOpts}</select></label>`,
    '<label><strong>4. Your name (human approver)</strong><br/>',
    '<input class="sov-input" name="ownerName" data-testid="setup-owner-name" value="Owner" required style="width:100%;margin-top:4px"/></label>',
    '<input type="hidden" name="ownerHandle" value="owner"/>',
    '<div><button type="submit" data-testid="setup-submit" class="sov-btn sov-btn-primary">Create Books &amp; Open Workspace</button></div>',
    '<div id="sov-setup-status" class="sov-metric-sub" role="alert"></div>',
    '</form>',
  ].join('');
  return renderWizardStep({
    stepNumber: 1,
    totalSteps: 1,
    title: 'Welcome to Sovereign Accounting',
    description: 'Set up your local, private books in under 30 seconds — zero command line, zero cloud lock-in.',
    bodyHtml: formBody,
  });
}

function renderDefaultMainHtml(session: UiWorkspaceSession, route: UiRouteId): { readonly mainHtml: string; readonly openProposals: number } {
  if (route === 'setup' || session.activeBooksPath === null) {
    return { mainHtml: renderSetupWizardHtml(), openProposals: 0 };
  }
  const books = Books.open(session.activeBooksPath);
  try {
    const s = books.status();
    const v = books.verify();
    const banner = v.ok
      ? renderBanner({ tone: 'ok', message: `Ledger hash chain verified (${String(s.entries)} posted entries, ${String(s.openProposals)} awaiting review).` })
      : renderBanner({ tone: 'danger', message: 'Ledger integrity check reported issues.' });
    const tiles = [
      '<div class="sov-grid">',
      renderMetricTile({ label: 'Active Books', value: s.name, subtitle: `Tier: ${session.activeTier}` }),
      renderMetricTile({ label: 'Posted Entries', value: String(s.entries), tone: 'ok' }),
      renderMetricTile({ label: 'Needs Review', value: String(s.openProposals), tone: s.openProposals > 0 ? 'warn' : 'ok' }),
      renderMetricTile({ label: 'Source Documents', value: String(s.sources) }),
      '</div>',
    ].join('');
    const tabs = renderTabs([
      { id: 'overview', label: 'Overview', href: '/', active: route === 'home' },
      { id: 'transactions', label: 'Review Queue', href: '/transactions', active: route === 'transactions' },
      { id: 'reconcile', label: 'Reconcile', href: '/reconcile', active: route === 'reconcile' },
      { id: 'reports', label: 'Reports', href: '/reports', active: route === 'reports' },
      { id: 'firm', label: 'Firm Binder', href: '/firm', active: route === 'firm' },
    ]);
    const stepCards = [
      '<div class="sov-grid">',
      renderCard({
        title: '1. Drop your bank statement here',
        bodyHtml: '<p class="sov-metric-sub">Upload a CSV, OFX, or Excel bank file in one click.</p><a class="sov-btn sov-btn-primary" data-testid="home-step-import" href="/transactions">Add Bank File</a>',
      }),
      renderCard({
        title: '2. Approve items needing your OK',
        bodyHtml: `<p class="sov-metric-sub">${String(s.openProposals)} item(s) waiting for a quick yes or no.</p><a class="sov-btn" data-testid="home-step-review" href="/transactions">Review Items</a>`,
      }),
      renderCard({
        title: '3. Check your bank balance',
        bodyHtml: '<p class="sov-metric-sub">Match your statement ending balance to zero difference.</p><a class="sov-btn" data-testid="home-step-reconcile" href="/reconcile">Start Bank Check-Up</a>',
      }),
      renderCard({
        title: '4. Download your tax packet',
        bodyHtml: '<p class="sov-metric-sub">Get clean reports and a ready-to-share tax summary.</p><a class="sov-btn" data-testid="home-step-reports" href="/reports">Open Tax Packet</a>',
      }),
      '</div>',
    ].join('');
    const card = stepCards;
    return { mainHtml: [banner, tabs, tiles, card].join('\n'), openProposals: s.openProposals };
  } finally {
    books.close();
  }
}

function renderCommandPaletteDrawer(): string {
  return renderModalDrawer({
    id: 'sov-cmd-drawer',
    title: 'Command Palette',
    bodyHtml: [
      '<input id="sov-cmd-input" data-testid="cmd-palette-input" class="sov-input" placeholder="Jump to Dashboard, Reconcile, Trial Balance, Organizer..." style="width:100%;margin-bottom:12px"/>',
      '<div style="display:flex;flex-direction:column;gap:6px">',
      '<a class="sov-btn" href="/">Dashboard</a>',
      '<a class="sov-btn" href="/transactions">Transactions &amp; Review Queue</a>',
      '<a class="sov-btn" href="/reconcile">Bank Reconciliation</a>',
      '<a class="sov-btn" href="/arap">Invoices, Bills &amp; 1099</a>',
      '<a class="sov-btn" href="/reports">Reports &amp; 6-Column Trial Balance</a>',
      '<a class="sov-btn" href="/firm">Firm Binder (Proforma, Organizer, Checklists, Bundle)</a>',
      '</div>',
    ].join(''),
  });
}

/** Renders the complete HTML workspace page for the active route. */
export function renderWorkspaceShellPage(
  session: UiWorkspaceSession,
  route: UiRouteId,
  csrfToken: string,
  options: { readonly customMainHtml?: string; readonly debugEnabled?: boolean } = {},
): string {
  const clients = listWorkspaceClients(session.rootDir);
  const rendered =
    options.customMainHtml === undefined
      ? renderDefaultMainHtml(session, route)
      : { mainHtml: options.customMainHtml, openProposals: 0 };
  const tierBadge = renderBadge(session.activeTier.toUpperCase(), 'accent');
  const switcherHtml = renderClientSwitcher(clients, session.activeBooksPath);
  const rightButtons = [
    '<button type="button" class="sov-btn" data-open-drawer="sov-cmd-drawer" data-testid="btn-command-palette">Search (Ctrl+K)</button>',
    '<a class="sov-btn sov-btn-primary" href="/setup" data-testid="btn-new-books">+ New</a>',
    '<button type="button" id="sov-theme-toggle" data-testid="btn-theme-toggle" class="sov-btn">Theme</button>',
  ].join('');
  const cmdDrawer = renderCommandPaletteDrawer();
  const doc = renderAppShell({
    title: 'Sovereign Accounting',
    cssHref: '/assets/sovereign.css',
    scriptHref: '/assets/app.js',
    theme: session.theme,
    csrfToken,
    topBarHtml: renderTopBar({
      productTitle: 'Sovereign Accounting',
      leftSlotHtml: `${tierBadge}${switcherHtml}`,
      rightSlotHtml: rightButtons,
    }),
    leftNavHtml: renderLeftNav(buildNavItems(route, session.activeTier, rendered.openProposals)),
    mainHtml: rendered.mainHtml,
    drawerHtml: cmdDrawer,
    shortcutBarHtml: renderShortcutBar(SOVEREIGN_SHORTCUTS),
  });
  return options.debugEnabled === true ? doc.replace('</head>', '<meta name="sov-debug" content="1"/></head>') : doc;
}

const APP_JS = `(function () {
  'use strict';
  var csrfMeta = document.querySelector('meta[name="sov-csrf"]');
  var csrf = csrfMeta ? csrfMeta.getAttribute('content') || '' : '';
  var debugEnabled = document.querySelector('meta[name="sov-debug"]') !== null;
  function logDebug(kind, data) {
    if (!debugEnabled) return;
    postJson('/api/debug-log', Object.assign({ kind: kind, path: window.location.pathname }, data || {}));
  }
  if (debugEnabled) {
    window.addEventListener('error', function (ev) { logDebug('client_error', { message: String(ev.message || 'error') }); });
    window.addEventListener('unhandledrejection', function (ev) { logDebug('client_error', { message: String(ev.reason || 'rejection') }); });
    document.addEventListener('click', function (ev) {
      var el = ev.target && ev.target.closest ? ev.target.closest('[data-testid],button,a') : ev.target;
      if (!el) return;
      logDebug('click', { testid: el.getAttribute ? (el.getAttribute('data-testid') || '') : '', tag: String(el.tagName || ''), label: String(el.textContent || '').trim().slice(0, 64), x: ev.clientX || 0, y: ev.clientY || 0 });
    });
    document.addEventListener('change', function (ev) {
      var el = ev.target;
      if (!el || !el.getAttribute) return;
      logDebug('input_change', { testid: el.getAttribute('data-testid') || '', name: el.getAttribute('name') || '' });
    });
  }
  function postJson(url, body) {
    return new Promise(function (resolve) {
      var xhr = new XMLHttpRequest();
      xhr.open('POST', url, true);
      xhr.setRequestHeader('Content-Type', 'application/json');
      xhr.setRequestHeader('X-Sovereign-CSRF', csrf);
      xhr.onload = function () {
        var parsed = {};
        try { parsed = JSON.parse(xhr.responseText || '{}'); } catch (_e) { parsed = {}; }
        resolve({ ok: xhr.status >= 200 && xhr.status < 300, data: parsed });
      };
      xhr.onerror = function () { resolve({ ok: false, data: { error: 'Network error' } }); };
      xhr.send(JSON.stringify(body));
    });
  }
  var savedTheme = window.localStorage ? window.localStorage.getItem('sov-theme') : null;
  if (savedTheme === 'light') document.documentElement.removeAttribute('data-theme');
  else if (savedTheme === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
  var themeBtn = document.getElementById('sov-theme-toggle');
  if (themeBtn) {
    themeBtn.addEventListener('click', function () {
      var isDark = document.documentElement.getAttribute('data-theme') === 'dark';
      if (isDark) { document.documentElement.removeAttribute('data-theme'); if (window.localStorage) window.localStorage.setItem('sov-theme', 'light'); }
      else { document.documentElement.setAttribute('data-theme', 'dark'); if (window.localStorage) window.localStorage.setItem('sov-theme', 'dark'); }
    });
  }
  function toggleDrawer(id, open) {
    var el = document.getElementById(id);
    if (!el) return;
    if (open) el.removeAttribute('hidden'); else el.setAttribute('hidden', '');
  }
  document.addEventListener('click', function (ev) {
    var t = ev.target;
    if (!t || !t.getAttribute) return;
    var openId = t.getAttribute('data-open-drawer');
    if (openId) toggleDrawer(openId, true);
    var closeId = t.getAttribute('data-close-drawer');
    if (closeId) toggleDrawer(closeId, false);
  });
  var ROUTE_KEYS = { a: '/reports', r: '/reconcile', i: '/arap', w: '/arap', j: '/transactions', f: '/transactions' };
  document.addEventListener('keydown', function (ev) {
    if (!ev.ctrlKey && !ev.metaKey) return;
    var k = String(ev.key || '').toLowerCase();
    if (k === 'k') { ev.preventDefault(); toggleDrawer('sov-cmd-drawer', true); var inp = document.getElementById('sov-cmd-input'); if (inp) inp.focus(); }
    else if (Object.prototype.hasOwnProperty.call(ROUTE_KEYS, k)) { ev.preventDefault(); window.location.href = ROUTE_KEYS[k]; }
  });
  var switcher = document.getElementById('sov-client-switcher');
  if (switcher) {
    switcher.addEventListener('change', function () {
      postJson('/api/switch-client', { clientId: switcher.value }).then(function (res) { if (res.ok) window.location.reload(); });
    });
  }
  var wizardForm = document.getElementById('sov-setup-form');
  if (wizardForm) {
    wizardForm.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var fd = new FormData(wizardForm);
      postJson('/api/setup', {
        tier: String(fd.get('tier') || 'business'),
        name: String(fd.get('name') || ''),
        ownerHandle: String(fd.get('ownerHandle') || 'owner'),
        ownerName: String(fd.get('ownerName') || 'Owner'),
        templateId: String(fd.get('templateId') || 'sole-prop-schedule-c')
      }).then(function (res) {
        var msg = document.getElementById('sov-setup-status');
        if (res.ok) window.location.href = '/';
        else if (msg) msg.textContent = (res.data && res.data.error) ? res.data.error : 'Setup failed';
      });
    });
  }
})();`;

/** Returns the offline CSP-safe client JavaScript served at /assets/app.js. */
export function buildClientAppJs(): string {
  return APP_JS;
}
