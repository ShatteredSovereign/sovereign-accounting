/**
 * UI-first workspace shell renderer for `sa ui`.
 * Uses standard everyday financial labels, Guided/Standard/CPA view density,
 * and dispatches all 6 live interactive screens against the real Books engine.
 */
import { Books } from '../core/books.ts';
import type { EngagementSummary } from '../firm/portfolio.ts';
import { loadModuleRegistryState } from '../modules/index.ts';
import { listCoaTemplates, type WorkspaceTier } from '../templates/coa-templates.ts';
import type { PopoutRouteParams } from '../workspace/index.ts';

export { buildClientAppJs } from './client-app.ts';
import { renderTutorialOverlayHtml, renderAppSupportInfoPanel } from './tutorial.ts';
import {
  SOVEREIGN_SHORTCUTS,
  escapeHtml,
  renderAppShell,
  renderBadge,
  renderLeftNav,
  renderShortcutBar,
  renderTopBar,
  renderWizardStep,
  type LeftNavItem,
} from './design-system/index.ts';
import {
  renderArapScreen,
  renderAiChatDrawerHtml,
  renderFirmMfaCards,
  renderFirmScreen,
  renderFirmServerScreen,
  renderHelpWikiScreen,
  renderHubScreen,
  renderLicenseScreen,
  renderHomeScreen,
  renderIngestionScreen,
  renderModulesScreen,
  renderEnhancedCommandPaletteDrawer,
  renderOnboardingScreen,
  renderPracticeScreen,
  renderGlobalIntakeTrayDrawer,
  renderOwnerAclDrawer,
  renderPeriodCloseScreen,
  renderCloseWorkpapersScreen,
  renderPopoutBanner,
  renderTermsModalHtml,
  renderReconcileScreen,
  renderReportsScreen,
  renderSettingsScreen,
  renderTransactionsScreen,
} from './screens/index.ts';
import { listWorkspaceClients, type UiViewDensity, type UiWorkspaceSession } from './workspace-state.ts';


/** Supported UI workspace routes. */
export type UiRouteId = 'home' | 'setup' | 'transactions' | 'reconcile' | 'period-close' | 'close' | 'arap' | 'reports' | 'firm' | 'practice' | 'settings' | 'modules' | 'hub' | 'license' | 'firm-server' | 'ingestion' | 'onboarding' | 'help';

function buildNavItems(
  active: UiRouteId,
  tier: WorkspaceTier,
  density: UiViewDensity,
  openProposals: number,
): readonly LeftNavItem[] {
  const badge = openProposals > 0 ? String(openProposals) : undefined;
  const items: LeftNavItem[] = [
    { id: 'home', label: 'Home', href: '/', active: active === 'home', group: 'Workspace' },
    {
      id: 'transactions',
      label: 'Transactions',
      href: '/transactions',
      active: active === 'transactions',
      ...(badge === undefined ? {} : { badge }),
      group: 'Workspace',
    },
    { id: 'reconcile', label: 'Reconcile', href: '/reconcile', active: active === 'reconcile', group: 'Workspace' },
    { id: 'period-close', label: 'Period Close', href: '/period-close', active: active === 'period-close', group: 'Workspace' },
    { id: 'close', label: 'Close Workpapers', href: '/close', active: active === 'close', group: 'Workspace' },
  ];
  if (tier !== 'personal' || density === 'cpa') {
    items.push({ id: 'arap', label: 'Invoices & Bills', href: '/arap', active: active === 'arap', group: 'Workspace' });
  }
  items.push({
    id: 'reports',
    label: 'Reports & Tax Packet',
    href: '/reports',
    active: active === 'reports',
    group: 'Reporting',
  });
  items.push({ id: 'practice', label: 'Practice & Busy Season', href: '/practice', active: active === 'practice', group: 'Reporting' });
  if (tier === 'firm' || density === 'cpa') {
    items.push({ id: 'firm', label: 'Firm Binder', href: '/firm', active: active === 'firm', group: 'Reporting' });
  }
  items.push(
    { id: 'modules', label: 'Modules & Add-Ons', href: '/modules', active: active === 'modules', group: 'System' },
    { id: 'hub', label: 'Sibling UI Hub', href: '/hub', active: active === 'hub', group: 'System' },
    { id: 'license', label: 'License & Checkout', href: '/license', active: active === 'license', group: 'System' },
    { id: 'firm-server', label: 'Firm Server & Access', href: '/firm-server', active: active === 'firm-server', group: 'System' },
    { id: 'ingestion', label: 'Legacy Ingestion', href: '/ingestion', active: active === 'ingestion', group: 'System' },
    { id: 'onboarding', label: 'Guided Onboarding', href: '/onboarding', active: active === 'onboarding', group: 'System' },
    { id: 'help', label: 'Offline Help Wiki', href: '/help', active: active === 'help', group: 'System' },
    { id: 'settings', label: 'Backup & Settings', href: '/settings', active: active === 'settings', group: 'System' },
  );
  return items;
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

function renderDensitySelect(density: UiViewDensity): string {
  const opts: readonly [UiViewDensity, string][] = [
    ['guided', 'View: Guided'],
    ['standard', 'View: Standard'],
    ['cpa', 'View: CPA / Firm'],
  ];
  const html = opts
    .map(([v, label]) => `<option value="${v}"${v === density ? ' selected' : ''}>${label}</option>`)
    .join('');
  return `<select id="sov-density-select" data-testid="view-density-select" class="sov-select" aria-label="View density">${html}</select>`;
}

function renderSetupWizardHtml(): string {
  const templateOpts = listCoaTemplates()
    .map((t) => `<option value="${escapeHtml(t.id)}"${t.id === 'sole-prop-schedule-c' ? ' selected' : ''}>${escapeHtml(t.label)} (${escapeHtml(t.tier)})</option>`)
    .join('');
  const formBody = [
    '<form id="sov-setup-form" data-testid="setup-form" class="sov-stack sov-form-narrow">',
    '<label><strong>1. How are you using Sovereign Accounting?</strong><br/>',
    '<select class="sov-select sov-full" name="tier" data-testid="setup-tier">',
    '<option value="personal">Personal Finances &amp; Tax Readiness</option>',
    '<option value="business" selected>Solo / Small Business Books</option>',
    '<option value="firm">Multi-Client Accounting Firm</option>',
    '</select></label>',
    '<label><strong>2. Name your books or client entity</strong><br/>',
    '<input class="sov-input sov-full" name="name" data-testid="setup-name" placeholder="e.g. Bayou Craft LLC" required/></label>',
    '<label><strong>3. Chart of Accounts template</strong><br/>',
    `<select class="sov-select sov-full" name="templateId" data-testid="setup-template">${templateOpts}</select></label>`,
    '<label><strong>4. Your name (human approver)</strong><br/>',
    '<input class="sov-input sov-full" name="ownerName" data-testid="setup-owner-name" value="Owner" required/></label>',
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

function renderCoreScreen(
  session: UiWorkspaceSession,
  route: UiRouteId,
  books: Books,
  periodThrough?: string,
): string {
  switch (route) {
    case 'transactions':
      return renderTransactionsScreen(session, books);
    case 'reconcile':
      return renderReconcileScreen(session, books);
    case 'period-close':
      return renderPeriodCloseScreen(session, books, periodThrough);
    case 'arap':
      return renderArapScreen(session);
    case 'reports':
      return renderReportsScreen(session, books);
    case 'firm':
      return [renderFirmScreen(session, books), renderFirmMfaCards(session)].join('\n');
    case 'settings':
      return renderSettingsScreen(session);
    default:
      return renderHomeScreen(session, books);
  }
}

function renderScreenForRoute(
  session: UiWorkspaceSession,
  route: UiRouteId,
  books: Books,
  periodThrough?: string,
): string {
  if (route === 'close') return renderCloseWorkpapersScreen(session, books);
  return renderCoreScreen(session, route, books, periodThrough);
}

const SYSTEM_ROUTE_RENDERERS: ReadonlyMap<UiRouteId, (session: UiWorkspaceSession) => string> = new Map([
  ['modules', renderModulesScreen],
  ['hub', renderHubScreen],
  ['license', renderLicenseScreen],
  ['firm-server', renderFirmServerScreen],
  ['ingestion', renderIngestionScreen],
  ['onboarding', renderOnboardingScreen],
  ['practice', renderPracticeScreen],
  ['help', () => renderHelpWikiScreen()],
]);

function renderSystemRouteHtml(session: UiWorkspaceSession, route: UiRouteId): string | null {
  const renderer = SYSTEM_ROUTE_RENDERERS.get(route);
  return renderer === undefined ? null : renderer(session);
}

function renderDefaultMainHtml(
  session: UiWorkspaceSession,
  route: UiRouteId,
  periodThrough?: string,
): { readonly mainHtml: string; readonly openProposals: number } {
  const sysHtml = renderSystemRouteHtml(session, route);
  if (sysHtml !== null) return { mainHtml: sysHtml, openProposals: 0 };
  if (route === 'setup' || session.activeBooksPath === null) {
    return { mainHtml: renderSetupWizardHtml(), openProposals: 0 };
  }
  const books = Books.open(session.activeBooksPath);
  try {
    return {
      mainHtml: renderScreenForRoute(session, route, books, periodThrough),
      openProposals: books.status().openProposals,
    };
  } finally {
    books.close();
  }
}

function buildTopBarContextSlots(session: UiWorkspaceSession, clients: readonly EngagementSummary[]): { readonly leftHtml: string; readonly aiBtn: string } {
  const ctxState = session.contextBus.getState();
  const modState = loadModuleRegistryState(session.dataDir).enabled;
  const tierBadge = renderBadge(session.activeTier.toUpperCase(), 'accent');
  const seatBadge = `<span data-testid="ctx-seat-badge">${renderBadge(`${ctxState.activeSeatName} · ${ctxState.activeSeatRole}`, 'neutral')}</span>`;
  const yearOpts = [2026, 2025, 2024, 2023, 2022].map((y) => `<option value="${y}"${ctxState.taxYear === y ? ' selected' : ''}>TY ${y}</option>`).join('');
  const taxYearHtml = `<select id="sov-tax-year" data-testid="ctx-tax-year-select" class="sov-select" aria-label="Active tax year">${yearOpts}</select>`;
  const leftHtml = `${tierBadge}${renderClientSwitcher(clients, session.activeBooksPath)}${taxYearHtml}${seatBadge}`;
  const aiBtn = modState['ai-assistant'] ? '<button type="button" class="sov-btn" data-open-drawer="sov-ai-drawer" data-testid="btn-ai-drawer">AI Drawer</button>' : '';
  return { leftHtml, aiBtn };
}

/** Renders the complete HTML workspace page for the active route. */
export function renderWorkspaceShellPage(
  session: UiWorkspaceSession,
  route: UiRouteId,
  csrfToken: string,
  options: { readonly customMainHtml?: string; readonly debugEnabled?: boolean; readonly popout?: PopoutRouteParams; readonly periodThrough?: string } = {},
): string {
  const clients = listWorkspaceClients(session.rootDir);
  const rendered =
    options.customMainHtml === undefined
      ? renderDefaultMainHtml(session, route, options.periodThrough)
      : { mainHtml: options.customMainHtml, openProposals: 0 };
  const topCtx = buildTopBarContextSlots(session, clients);
  const rightButtons = [
    topCtx.aiBtn,
    '<button type="button" class="sov-btn" data-testid="btn-guide-features" data-action="guide-reopen">Guide &amp; Features</button>',
    renderDensitySelect(session.viewDensity),
    '<button type="button" class="sov-btn" data-open-drawer="sov-intake-drawer" data-testid="btn-intake-tray">Intake Tray</button>',
    '<button type="button" class="sov-btn" data-open-drawer="sov-acl-drawer" data-testid="btn-acl-drawer">Permissions</button>',
    '<button type="button" id="sov-replay-tutorial" data-testid="btn-replay-tutorial" class="sov-btn">Replay Tutorial</button>',
    '<button type="button" class="sov-btn" data-open-drawer="sov-cmd-drawer" data-testid="btn-command-palette">Search (Ctrl+K)</button>',
    '<a class="sov-btn sov-btn-primary" href="/setup" data-testid="btn-new-books">+ New Books</a>',
    '<button type="button" id="sov-theme-toggle" data-testid="btn-theme-toggle" class="sov-btn">Theme</button>',
  ].join('');
  const doc = renderAppShell({
    title: 'Sovereign Accounting',
    cssHref: '/assets/sovereign.css',
    scriptHref: '/assets/app.js',
    themeInitHref: '/assets/theme-init.js',
    theme: session.theme,
    csrfToken,
    topBarHtml: renderTopBar({
      productTitle: 'Sovereign Accounting',
      leftSlotHtml: topCtx.leftHtml,
      rightSlotHtml: rightButtons,
    }),
    leftNavHtml: options.popout?.popout === true ? '' : renderLeftNav(buildNavItems(route, session.activeTier, session.viewDensity, rendered.openProposals)),
    sidebarFooterHtml: options.popout?.popout === true ? '' : `<div class="sov-sidebar-footer">${renderAppSupportInfoPanel('n/a')}</div>`,
    mainHtml: `${renderTermsModalHtml(session)}${options.popout ? renderPopoutBanner(options.popout) : ''}${rendered.mainHtml}`,
    drawerHtml: `${renderEnhancedCommandPaletteDrawer()}${renderGlobalIntakeTrayDrawer(session)}${renderOwnerAclDrawer(session)}${renderAiChatDrawerHtml(session)}${renderTutorialOverlayHtml()}`,
    shortcutBarHtml: session.viewDensity === 'cpa' ? renderShortcutBar(SOVEREIGN_SHORTCUTS) : '',
    disclaimerBarHtml: '<footer class="sov-disclaimer-bar" data-testid="app-disclaimer">Local-only workspace · zero background telemetry · perpetual offline use</footer>',
  });
  return options.debugEnabled === true ? doc.replace('</head>', '<meta name="sov-debug" content="1"/></head>') : doc;
}
