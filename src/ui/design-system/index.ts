/**
 * Public API of the standalone Sovereign Public UI Design System (`sovereign-accounting/ui-kit`).
 * Zero runtime dependencies and zero domain imports so sibling apps can share it directly.
 */
export { SOVEREIGN_BRAND, renderSovereignEmblemSvg, renderSovereignWordmark } from './brand.ts';
export {
  SOVEREIGN_SHORTCUTS,
  evaluateInlineMath,
  filterCommandPalette,
  matchKeyboardShortcut,
  nextTheme,
  stepQuickBooksDate,
} from './client-helpers.ts';
export {
  renderBadge,
  renderBanner,
  renderCard,
  renderChecklistItem,
  renderDataTable,
  renderEmptyState,
  renderMetricTile,
  renderWizardStep,
  type DataTableCell,
  type DataTableColumn,
  type SemanticTone,
} from './components.ts';
export { escapeHtml, sanitizeHref } from './escape.ts';
export {
  renderAppShell,
  renderLeftNav,
  renderModalDrawer,
  renderShortcutBar,
  renderSplitPane,
  renderTabs,
  renderTopBar,
  type LeftNavItem,
  type ShortcutHint,
  type WorkspaceTabItem,
} from './layout.ts';
export {
  SOVEREIGN_DARK_TOKENS,
  SOVEREIGN_LIGHT_TOKENS,
  SOVEREIGN_TYPOGRAPHY,
  buildDesignSystemCss,
  buildThemeCssVars,
  type SovereignThemeTokens,
} from './tokens.ts';
