import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  SOVEREIGN_BRAND,
  SOVEREIGN_DARK_TOKENS,
  SOVEREIGN_LIGHT_TOKENS,
  SOVEREIGN_SHORTCUTS,
  buildDesignSystemCss,
  buildThemeCssVars,
  escapeHtml,
  evaluateInlineMath,
  filterCommandPalette,
  matchKeyboardShortcut,
  nextTheme,
  renderAppShell,
  renderBadge,
  renderBanner,
  renderCard,
  renderChecklistItem,
  renderDataTable,
  renderEmptyState,
  renderLeftNav,
  renderMetricTile,
  renderModalDrawer,
  renderShortcutBar,
  renderSovereignEmblemSvg,
  renderSovereignWordmark,
  renderSplitPane,
  renderTabs,
  renderTopBar,
  renderWizardStep,
  sanitizeHref,
  stepQuickBooksDate,
} from '../../src/ui/design-system/index.ts';

describe('Standalone Public Sovereign UI Design System (./ui-kit)', () => {
  it('stays 100% decoupled from accounting/ledger/firm domain modules and offline-only', () => {
    const dir = join(process.cwd(), 'src/ui/design-system');
    const files = readdirSync(dir).filter((f) => f.endsWith('.ts'));
    for (const f of files) {
      const src = readFileSync(join(dir, f), 'utf8');
      assert.equal(src.includes('../core/'), false, `${f} must not import ../core/`);
      assert.equal(src.includes('../firm/'), false, `${f} must not import ../firm/`);
      assert.equal(src.includes('../export/'), false, `${f} must not import ../export/`);
      assert.equal(src.includes('https://'), false, `${f} must stay 100% offline with zero external URLs`);
    }
    const css = buildDesignSystemCss();
    assert.equal(css.includes('--sov-bg-canvas: ' + SOVEREIGN_LIGHT_TOKENS.bgCanvas), true);
    assert.equal(css.includes('--sov-bg-canvas: ' + SOVEREIGN_DARK_TOKENS.bgCanvas), true);
    assert.equal(css.includes('tabular-nums'), true);
    assert.equal(css.includes('@media print'), true);
    assert.equal(css.includes('.sov-forensic-pre'), true);
    assert.equal(buildThemeCssVars().includes('[data-theme="dark"]'), true);
    assert.equal(SOVEREIGN_BRAND.suiteName, 'Sovereign');
    assert.equal(renderSovereignEmblemSvg(Number.NaN).includes('width="28"'), true);
    assert.equal(renderSovereignWordmark('Sovereign Accounting').includes('<svg'), true);
  });

  it('strictly escapes XSS and blocks unsafe hrefs across every component slot', () => {
    const xss = '<script>alert("xss")</script>';
    assert.equal(escapeHtml(xss).includes('<script>'), false);
    assert.equal(sanitizeHref('javascript:alert(1)'), '#');
    assert.equal(sanitizeHref('https://evil.example/steal'), '#');
    assert.equal(sanitizeHref('//evil.example/steal'), '#');
    assert.equal(sanitizeHref('/reports'), '/reports');
    assert.equal(sanitizeHref('#tb-1000'), '#tb-1000');

    const html = renderAppShell({
      title: xss,
      cssHref: '/assets/sovereign.css',
      scriptHref: '/assets/app.js',
      theme: 'dark',
      csrfToken: 'tok-123',
      topBarHtml: renderTopBar({ productTitle: xss, leftSlotHtml: renderBadge(xss, 'ok') }),
      leftNavHtml: renderLeftNav([
        { id: 'home', label: xss, href: 'javascript:evil()', active: true, badge: '3', group: xss },
      ]),
      mainHtml: [
        renderBanner({ tone: 'warn', message: xss }),
        renderMetricTile({ label: xss, value: '$1,234.56', subtitle: xss, tone: 'ok' }),
        renderCard({
          id: 'card-1',
          title: xss,
          actionsHtml: renderBadge('Ready', 'accent'),
          bodyHtml: renderDataTable({
            columns: [{ label: xss }, { label: 'Amount', numeric: true }],
            rows: [[{ text: xss, href: 'javascript:evil()' }, { text: '$10.00', numeric: true }]],
          }),
        }),
        renderDataTable({ columns: [{ label: 'Empty' }], rows: [], emptyMessage: xss }),
        renderEmptyState({ title: xss, description: xss }),
        renderSplitPane(renderTabs([{ id: 't1', label: xss, href: '#t1', active: true }]), renderChecklistItem({ id: 'c1', title: xss, detail: xss, statusLabel: 'YES', tone: 'ok' })),
        renderWizardStep({ stepNumber: 1, totalSteps: 3, title: xss, description: xss, bodyHtml: '<p>Step</p>' }),
      ].join('\n'),
      drawerHtml: renderModalDrawer({ id: 'd1', title: xss, bodyHtml: '<p>Detail</p>', open: true }),
      shortcutBarHtml: renderShortcutBar(SOVEREIGN_SHORTCUTS),
    });

    assert.equal(html.includes('<script>alert'), false);
    assert.equal(html.includes('javascript:'), false);
    assert.equal(html.includes('data-theme="dark"'), true);
    assert.equal(html.includes('sov-csrf'), true);

    // Exercise default light-mode / closed-drawer / inactive-nav / optional-slot branches
    const minimal = renderAppShell({
      title: 'Minimal',
      cssHref: '/a.css',
      topBarHtml: renderTopBar({ productTitle: 'Sovereign' }),
      leftNavHtml: renderLeftNav([{ id: 'x', label: 'X', href: '/x' }]),
      mainHtml: [
        renderCard({ title: 'Plain', bodyHtml: renderEmptyState({ title: 'Nothing' }) }),
        renderMetricTile({ label: 'Cash', value: '$0.00' }),
        renderTabs([{ id: 't2', label: 'Tab 2', href: '#t2' }]),
        renderDataTable({ columns: [{ label: 'Col' }], rows: [[{ text: 'OK', tone: 'ok' }]] }),
      ].join(''),
      drawerHtml: renderModalDrawer({ id: 'd2', title: 'Closed', bodyHtml: '' }),
    });
    assert.equal(minimal.includes('data-theme="dark"'), false);
    assert.equal(minimal.includes(' hidden>'), true);
  });

  it('evaluates safe inline arithmetic without eval and rejects hostile/malformed expressions (FM-028, FM-029)', () => {
    assert.equal(evaluateInlineMath('=125.50+34.25*2'), 194);
    assert.equal(evaluateInlineMath('(100 + 50) / 3'), 50);
    assert.equal(evaluateInlineMath('-45.5 + 10.5'), -35);
    assert.equal(evaluateInlineMath('1200/12'), 100);

    // Hostile / malformed / divide-by-zero / depth-bomb / oversized expressions return null
    assert.equal(evaluateInlineMath(''), null);
    assert.equal(evaluateInlineMath('10 / 0'), null);
    assert.equal(evaluateInlineMath('process.exit(1)'), null);
    assert.equal(evaluateInlineMath('1 + 2)'), null);
    assert.equal(evaluateInlineMath('(1 + 2'), null);
    assert.equal(evaluateInlineMath('('.repeat(25) + '1' + ')'.repeat(25)), null);
    assert.equal(evaluateInlineMath('1+'.repeat(80) + '1'), null);
    assert.equal(evaluateInlineMath('1e999 * 1e999'), null);
  });

  it('supports QuickBooks date stepping, keyboard shortcuts, command palette, and theme toggle (FM-026)', () => {
    assert.equal(stepQuickBooksDate('2026-02-28', '+'), '2026-03-01');
    assert.equal(stepQuickBooksDate('2026-03-01', '-'), '2026-02-28');
    assert.equal(stepQuickBooksDate('2026-06-15', 't', '2026-12-25'), '2026-12-25');
    assert.equal(stepQuickBooksDate('2026-06-15', 'm'), '2026-06-01');
    assert.equal(stepQuickBooksDate('2026-02-15', 'h'), '2026-02-28');
    assert.equal(stepQuickBooksDate('2026-06-15', 'y'), '2026-01-01');
    assert.equal(stepQuickBooksDate('2026-06-15', 'r'), '2026-12-31');
    // Invalid date or unknown/prototype key stays unchanged
    assert.equal(stepQuickBooksDate('2026-02-30', '+'), '2026-02-30');
    assert.equal(stepQuickBooksDate('2026-06-15', 'constructor'), '2026-06-15');

    assert.equal(matchKeyboardShortcut({ ctrlKey: true, metaKey: false, key: 'k' }), 'command-palette');
    assert.equal(matchKeyboardShortcut({ ctrlKey: false, metaKey: true, key: 'Enter' }), 'save-and-close');
    assert.equal(matchKeyboardShortcut({ ctrlKey: false, metaKey: false, key: 'k' }), null);
    assert.equal(matchKeyboardShortcut({ ctrlKey: true, metaKey: false, key: '__proto__' }), null);
    assert.equal(matchKeyboardShortcut({ ctrlKey: true, metaKey: false, shiftKey: true, key: 'r' }), null);
    assert.equal(matchKeyboardShortcut({ ctrlKey: false, metaKey: true, shiftKey: true, key: 'R' }), null);
    assert.equal(matchKeyboardShortcut({ ctrlKey: true, metaKey: false, shiftKey: false, key: 'r' }), 'reconcile');

    const items = [
      { label: 'Bank Reconciliation', keywords: 'reconcile statement' },
      { label: 'Trial Balance', keywords: '6-column cpa' },
    ];
    assert.equal(filterCommandPalette(items, '').length, 2);
    assert.equal(filterCommandPalette(items, 'cpa').length, 1);
    assert.equal(nextTheme('light'), 'dark');
    assert.equal(nextTheme('dark'), 'light');
  });
});
