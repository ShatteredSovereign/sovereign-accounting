/**
 * App shell, navigation rail, top bar, tabs, split pane, drawer, and shortcut bar primitives.
 */
import { renderSovereignWordmark } from './brand.ts';
import { escapeHtml, sanitizeHref } from './escape.ts';

/** Navigation item rendered inside the persistent left rail. */
export interface LeftNavItem {
  readonly id: string;
  readonly label: string;
  readonly href: string;
  readonly active?: boolean;
  readonly badge?: string;
  readonly group?: string;
}

/** Tab descriptor rendered by renderTabs. */
export interface WorkspaceTabItem {
  readonly id: string;
  readonly label: string;
  readonly href: string;
  readonly active?: boolean;
}

/** Keyboard shortcut hint item for the footer shortcut bar. */
export interface ShortcutHint {
  readonly keys: string;
  readonly label: string;
}

/** Renders the sticky top bar with brand wordmark and left/right slot HTML. */
export function renderTopBar(input: {
  readonly productTitle: string;
  readonly leftSlotHtml?: string;
  readonly rightSlotHtml?: string;
}): string {
  return [
    '<header class="sov-topbar">',
    `<div class="sov-topbar-left">${renderSovereignWordmark(input.productTitle)}${input.leftSlotHtml ?? ''}</div>`,
    `<div class="sov-topbar-right">${input.rightSlotHtml ?? ''}</div>`,
    '</header>',
  ].join('');
}

function navLink(item: LeftNavItem, primary: ReadonlySet<string>, compact: boolean): string {
  const classes: string[] = [];
  if (item.active === true) classes.push('sov-active');
  if (compact && !primary.has(item.id) && item.active !== true) classes.push('sov-nav-secondary');
  const cls = classes.length > 0 ? ' class="' + classes.join(' ') + '"' : '';
  const badge = item.badge === undefined ? '' : '<span class="sov-badge sov-badge-neutral">' + escapeHtml(item.badge) + '</span>';
  return '<a href="' + sanitizeHref(item.href) + '" data-nav-id="' + escapeHtml(item.id) + '" data-testid="nav-' + escapeHtml(item.id) + '"' + cls + '><span>' + escapeHtml(item.label) + '</span>' + badge + '</a>';
}

function navGroup(item: LeftNavItem, lastGroup: string | undefined): string[] {
  if (item.group === undefined || item.group === lastGroup) return [];
  return ['<div class="sov-nav-group">' + escapeHtml(item.group) + '</div>'];
}

function compactNavControls(compact: boolean): string[] {
  if (!compact) return [];
  return [
    '<input class="sov-nav-expand" id="sov-nav-expand" type="checkbox" aria-label="Show all accounting sections, support, and billing" />',
    '<label class="sov-nav-more" for="sov-nav-expand"><span class="sov-more-closed">More sections ▾</span><span class="sov-more-open">Fewer sections ▴</span></label>',
  ];
}

/** Renders the persistent left navigation rail with optional section groupings. */
export function renderLeftNav(items: readonly LeftNavItem[]): string {
  const compact = items.length > 5;
  const parts: string[] = ['<nav class="sov-nav" aria-label="Primary">', ...compactNavControls(compact)];
  const primary = new Set(['home', 'transactions', 'reconcile', 'reports']);
  const secondaryActive = items.some((item) => item.active === true && !primary.has(item.id));
  if (secondaryActive) primary.delete('reports');
  let lastGroup: string | undefined;
  for (const item of items) {
    const group = navGroup(item, lastGroup);
    parts.push(...group, navLink(item, primary, compact));
    if (group.length > 0) lastGroup = item.group;
  }
  parts.push('</nav>');
  return parts.join('');
}

/** Renders a two-column split-screen workspace pane. */
export function renderSplitPane(leftHtml: string, rightHtml: string): string {
  return `<div class="sov-split"><div class="sov-split-left">${leftHtml}</div><div class="sov-split-right">${rightHtml}</div></div>`;
}

/** Renders a multi-tab workspace bar. */
export function renderTabs(tabs: readonly WorkspaceTabItem[]): string {
  const items = tabs
    .map((t) => {
      const cls = t.active === true ? 'sov-tab sov-active' : 'sov-tab';
      return `<a class="${cls}" href="${sanitizeHref(t.href)}" data-tab-id="${escapeHtml(t.id)}" data-testid="tab-${escapeHtml(t.id)}">${escapeHtml(t.label)}</a>`;
    })
    .join('');
  return `<div class="sov-tabs" role="tablist">${items}</div>`;
}

/** Renders a slide-over modal drawer for drill-down details or quick forms. */
export function renderModalDrawer(input: {
  readonly id: string;
  readonly title: string;
  readonly bodyHtml: string;
  readonly open?: boolean;
  readonly className?: string;
}): string {
  const hiddenAttr = input.open === true ? '' : ' hidden';
  const extraClass = input.className === undefined || input.className === '' ? '' : ` ${escapeHtml(input.className)}`;
  return [
    `<aside id="${escapeHtml(input.id)}" class="sov-drawer${extraClass}" role="dialog" aria-label="${escapeHtml(input.title)}"${hiddenAttr}>`,
    `<div class="sov-card-head sov-drawer-head"><h2 class="sov-card-title">${escapeHtml(input.title)}</h2><button type="button" class="sov-btn" data-close-drawer="${escapeHtml(input.id)}" data-testid="drawer-close-${escapeHtml(input.id)}">Close</button></div>`,
    input.bodyHtml,
    '</aside>',
  ].join('');
}

/** Renders the bottom keyboard shortcut reference bar. */
export function renderShortcutBar(hints: readonly ShortcutHint[]): string {
  const items = hints
    .map((h) => `<span><kbd class="sov-kbd">${escapeHtml(h.keys)}</kbd> ${escapeHtml(h.label)}</span>`)
    .join('');
  return `<footer class="sov-shortcut-bar">${items}</footer>`;
}

/** Renders a complete, CSP-clean HTML5 document wrapping the Sovereign App Shell. */
export function renderAppShell(input: {
  readonly title: string;
  readonly cssHref: string;
  readonly scriptHref?: string;
  readonly theme?: 'light' | 'dark';
  readonly topBarHtml: string;
  readonly leftNavHtml: string;
  readonly mainHtml: string;
  readonly drawerHtml?: string;
  readonly shortcutBarHtml?: string;
  readonly sidebarFooterHtml?: string;
  readonly disclaimerBarHtml?: string;
  readonly csrfToken?: string;
  readonly themeInitHref?: string;
}): string {
  const themeAttr = input.theme === 'dark' ? ' data-theme="dark"' : '';
  const csrfMeta = input.csrfToken === undefined ? '' : `<meta name="sov-csrf" content="${escapeHtml(input.csrfToken)}"/>`;
  const scriptTag = input.scriptHref === undefined ? '' : `<script src="${sanitizeHref(input.scriptHref)}" defer></script>`;
  const sidebarInner = `${input.leftNavHtml}${input.sidebarFooterHtml ?? ''}`;
  const sidebarHtml = sidebarInner === '' ? '' : `<aside class="sov-sidebar">${sidebarInner}</aside>`;
  return [
    '<!doctype html>',
    `<html lang="en"${themeAttr}><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>`,
    csrfMeta,
    `<title>${escapeHtml(input.title)}</title>`,
    `<link rel="stylesheet" href="${sanitizeHref(input.cssHref)}"/>`,
    input.themeInitHref === undefined ? '' : `<script src="${sanitizeHref(input.themeInitHref)}"></script>`,
    '</head><body>',
    `<div class="sov-shell">${input.topBarHtml}<div class="sov-workspace">${sidebarHtml}<main class="sov-main">${input.mainHtml}</main></div>${input.shortcutBarHtml ?? ''}${input.disclaimerBarHtml ?? ''}</div>`,
    input.drawerHtml ?? '',
    scriptTag,
    '</body></html>',
  ].join('\n');
}
