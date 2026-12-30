/**
 * Standalone public Sovereign UI design tokens.
 * Restrained Sovereign palette: deep purples, blacks/obsidians, muted golds, and balanced greens
 * in both Light ledger and Dark obsidian themes — clean and professional, never flashy.
 */

/** Named CSS custom-property token map for one theme polarity. */
export interface SovereignThemeTokens {
  readonly bgCanvas: string;
  readonly bgSurface: string;
  readonly bgSubtle: string;
  readonly bgNav: string;
  readonly border: string;
  readonly borderStrong: string;
  readonly inkPrimary: string;
  readonly inkSecondary: string;
  readonly inkMuted: string;
  readonly accent: string;
  readonly accentHover: string;
  readonly accentSoft: string;
  readonly gold: string;
  readonly ok: string;
  readonly okSoft: string;
  readonly warn: string;
  readonly warnSoft: string;
  readonly danger: string;
  readonly dangerSoft: string;
  readonly shadowSm: string;
  readonly shadowMd: string;
}

/** Clean Light ledger theme (warm off-white paper, obsidian ink, deep purple primary, muted gold, forest green). */
export const SOVEREIGN_LIGHT_TOKENS: SovereignThemeTokens = {
  bgCanvas: '#FAF9F7',
  bgSurface: '#FFFFFF',
  bgSubtle: '#F3F0F7',
  bgNav: '#13131A',
  border: '#E5E1EC',
  borderStrong: '#CBC3D8',
  inkPrimary: '#121118',
  inkSecondary: '#353144',
  inkMuted: '#655F78',
  accent: '#342056',
  accentHover: '#261642',
  accentSoft: '#F1ECF9',
  gold: '#A67C1E',
  ok: '#1F7A52',
  okSoft: '#EAF7F1',
  warn: '#A67C1E',
  warnSoft: '#FDF8EB',
  danger: '#B4232C',
  dangerSoft: '#FDF0F1',
  shadowSm: '0 1px 2px rgba(18, 17, 24, 0.06)',
  shadowMd: '0 4px 12px rgba(18, 17, 24, 0.09)',
};

/** Clean Dark obsidian workstation theme (obsidian surfaces, deep-purple borders, antique gold accent, emerald green). */
export const SOVEREIGN_DARK_TOKENS: SovereignThemeTokens = {
  bgCanvas: '#0C0C10',
  bgSurface: '#13131A',
  bgSubtle: '#1B1626',
  bgNav: '#09090D',
  border: '#241B35',
  borderStrong: '#3B2667',
  inkPrimary: '#F3F1F8',
  inkSecondary: '#CFC9DC',
  inkMuted: '#948CA8',
  accent: '#C9A24B',
  accentHover: '#D4AF37',
  accentSoft: '#241B35',
  gold: '#D4AF37',
  ok: '#2E9E6B',
  okSoft: '#102B20',
  warn: '#C9A24B',
  warnSoft: '#2B2312',
  danger: '#D64550',
  dangerSoft: '#2F1418',
  shadowSm: '0 1px 2px rgba(0, 0, 0, 0.4)',
  shadowMd: '0 6px 16px rgba(0, 0, 0, 0.5)',
};

/** System font stacks requiring zero external font downloads. */
export const SOVEREIGN_TYPOGRAPHY = {
  fontSans: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  fontMono: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
} as const;

function tokenBlock(tokens: SovereignThemeTokens): string {
  return [
    `--sov-bg-canvas: ${tokens.bgCanvas};`,
    `--sov-bg-surface: ${tokens.bgSurface};`,
    `--sov-bg-subtle: ${tokens.bgSubtle};`,
    `--sov-bg-nav: ${tokens.bgNav};`,
    `--sov-border: ${tokens.border};`,
    `--sov-border-strong: ${tokens.borderStrong};`,
    `--sov-ink: ${tokens.inkPrimary};`,
    `--sov-ink-2: ${tokens.inkSecondary};`,
    `--sov-ink-muted: ${tokens.inkMuted};`,
    `--sov-accent: ${tokens.accent};`,
    `--sov-accent-hover: ${tokens.accentHover};`,
    `--sov-accent-soft: ${tokens.accentSoft};`,
    `--sov-gold: ${tokens.gold};`,
    `--sov-ok: ${tokens.ok};`,
    `--sov-ok-soft: ${tokens.okSoft};`,
    `--sov-warn: ${tokens.warn};`,
    `--sov-warn-soft: ${tokens.warnSoft};`,
    `--sov-danger: ${tokens.danger};`,
    `--sov-danger-soft: ${tokens.dangerSoft};`,
    `--sov-shadow-sm: ${tokens.shadowSm};`,
    `--sov-shadow-md: ${tokens.shadowMd};`,
  ].join(' ');
}

/** Emits :root (Light ledger) and [data-theme="dark"] (Obsidian) CSS custom property blocks. */
export function buildThemeCssVars(): string {
  return [
    `:root { --sov-font-sans: ${SOVEREIGN_TYPOGRAPHY.fontSans}; --sov-font-mono: ${SOVEREIGN_TYPOGRAPHY.fontMono}; ${tokenBlock(SOVEREIGN_LIGHT_TOKENS)} }`,
    `[data-theme="dark"] { ${tokenBlock(SOVEREIGN_DARK_TOKENS)} }`,
    TERMS_MODAL_CSS,
  ].join('\n');
}

const CORE_CSS = `
*, *::before, *::after { box-sizing: border-box; }
html, body { margin: 0; padding: 0; height: 100%; overflow: hidden; background: var(--sov-bg-canvas); color: var(--sov-ink); font-family: var(--sov-font-sans); font-size: 15px; line-height: 1.5; }
.sov-num, td.sov-num, th.sov-num { font-variant-numeric: tabular-nums; text-align: right; white-space: nowrap; }
#sov-source-viewer pre { white-space: pre-wrap; max-height: 360px; overflow: auto; }
#sov-source-viewer img { max-width: 100%; height: auto; }
.sov-table .sov-btn { white-space: nowrap; }
.sov-mono { font-family: var(--sov-font-mono); font-size: 12.5px; }
.sov-shell { height: 100vh; display: flex; flex-direction: column; overflow: hidden; }
.sov-topbar { flex-shrink: 0; display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 8px 18px; background: var(--sov-bg-surface); border-bottom: 1px solid var(--sov-border); position: relative; z-index: 30; min-width: 0; flex-wrap: wrap; }
.sov-workspace { flex: 1; min-height: 0; display: flex; overflow: hidden; }
.sov-sidebar { flex: 0 0 240px; height: 100%; overflow: hidden; display: flex; flex-direction: column; background: var(--sov-bg-nav); color: #E2DFEC; border-right: 1px solid #241B35; }
.sov-topbar-left, .sov-topbar-right { display: flex; align-items: center; gap: 10px; min-width: 0; flex-wrap: wrap; }
.sov-topbar-right { justify-content: flex-end; }
@media (min-width: 901px) and (max-width: 1250px) {
  .sov-topbar { padding: 8px 14px; gap: 6px 12px; }
  .sov-topbar-right { flex: 1 1 100%; gap: 5px; justify-content: flex-start; }
  .sov-topbar-right .sov-btn { min-height: 30px; padding: 4px 8px; font-size: 12px; }
  .sov-topbar-right .sov-select { min-height: 30px; padding: 2px 6px; font-size: 12px; }
}
.sov-wordmark { display: inline-flex; align-items: center; gap: 8px; font-size: 15px; color: var(--sov-ink); letter-spacing: -0.01em; }
.sov-nav { background: var(--sov-bg-nav); color: #E2DFEC; padding: 14px 10px; display: flex; flex-direction: column; gap: 4px; flex: 1; min-height: 0; overflow-y: auto; }
.sov-nav-group { font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; color: #948CA8; padding: 10px 10px 4px; }
.sov-nav a, .sov-nav button.sov-nav-item { display: flex; align-items: center; justify-content: space-between; width: 100%; padding: 8px 10px; border-radius: 6px; border: none; background: transparent; color: #E2DFEC; text-decoration: none; font-size: 13.5px; cursor: pointer; text-align: left; }
.sov-nav a:hover, .sov-nav button.sov-nav-item:hover { background: #241B35; }
.sov-nav .sov-active { background: #342056; color: #FFFFFF; border-left: 3px solid #C9A24B; font-weight: 600; }
.sov-main { flex: 1; min-width: 0; min-height: 0; overflow-y: auto; overflow-x: auto; padding: 0 24px 20px; display: flex; flex-direction: column; gap: 16px; }
.sov-main::before { content: ''; display: block; height: 20px; flex-shrink: 0; }
.sov-card { background: var(--sov-bg-surface); border: 1px solid var(--sov-border); border-radius: 8px; padding: 16px; box-shadow: var(--sov-shadow-sm); min-width: 0; max-width: 100%; }
.sov-card-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 12px; min-width: 0; flex-wrap: wrap; }
.sov-card-title { margin: 0; font-size: 15px; font-weight: 600; color: var(--sov-ink); min-width: 0; overflow-wrap: anywhere; }
.sov-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; }
.sov-metric { background: var(--sov-bg-surface); border: 1px solid var(--sov-border); border-radius: 8px; padding: 14px 16px; box-shadow: var(--sov-shadow-sm); }
.sov-metric-label { font-size: 12px; color: var(--sov-ink-muted); margin-bottom: 4px; }
.sov-metric-value { font-size: 22px; font-weight: 700; font-variant-numeric: tabular-nums; color: var(--sov-ink); }
.sov-metric-sub { font-size: 12px; color: var(--sov-ink-2); margin-top: 4px; }
.sov-badge { display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border-radius: 999px; font-size: 11.5px; font-weight: 600; }
.sov-badge-neutral { background: var(--sov-bg-subtle); color: var(--sov-ink-2); }
.sov-badge-ok { background: var(--sov-ok-soft); color: var(--sov-ok); }
.sov-badge-warn { background: var(--sov-warn-soft); color: var(--sov-warn); }
.sov-badge-danger { background: var(--sov-danger-soft); color: var(--sov-danger); }
.sov-badge-accent { background: var(--sov-accent-soft); color: var(--sov-accent); border: 1px solid var(--sov-border-strong); }
.sov-table-wrap { overflow: visible; border: 1px solid var(--sov-border); border-radius: 6px; background: var(--sov-bg-surface); min-width: 0; max-width: 100%; }
.sov-ingestion-table-wrap { overflow: visible; }
.sov-table { width: 100%; border-collapse: separate; border-spacing: 0; font-size: 13.5px; table-layout: fixed; }
.sov-table thead { position: sticky; top: 0; background: var(--sov-bg-surface); z-index: 5; }
.sov-table thead th { position: sticky; top: 0; background: var(--sov-bg-surface); background-color: var(--sov-bg-surface); color: var(--sov-ink-2); font-weight: 600; text-align: left; padding: 9px 12px; border-bottom: 1px solid var(--sov-border-strong); box-shadow: 0 1px 0 var(--sov-bg-surface); z-index: 5; overflow-wrap: anywhere; }
.sov-table tbody td, .sov-table tfoot td { padding: 8px 12px; border-bottom: 1px solid var(--sov-border); vertical-align: top; overflow-wrap: anywhere; }
.sov-table tbody tr:hover { background: var(--sov-accent-soft); }
.sov-reports-table td.sov-num, .sov-reports-table th.sov-num { width: 8.5rem; }
.sov-drill-btn { white-space: normal; max-width: 100%; text-align: left; justify-content: flex-start; }
.sov-split { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; align-items: start; min-width: 0; }
.sov-split-left, .sov-split-right { min-width: 0; max-width: 100%; }
.sov-tabs { display: flex; gap: 4px; border-bottom: 1px solid var(--sov-border); padding-bottom: 0; overflow-x: auto; }
.sov-tab { padding: 8px 14px; border: 1px solid transparent; border-bottom: none; border-radius: 6px 6px 0 0; background: transparent; color: var(--sov-ink-2); cursor: pointer; font-size: 13px; text-decoration: none; }
.sov-tab.sov-active { background: var(--sov-bg-surface); border-color: var(--sov-border); border-top: 2px solid var(--sov-gold); color: var(--sov-accent); font-weight: 600; }
.sov-banner { padding: 10px 14px; border-radius: 6px; border: 1px solid var(--sov-border); font-size: 13.5px; display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.sov-banner-ok { background: var(--sov-ok-soft); border-color: var(--sov-ok); color: var(--sov-ok); }
.sov-banner-warn { background: var(--sov-warn-soft); border-color: var(--sov-warn); color: var(--sov-warn); }
.sov-banner-danger { background: var(--sov-danger-soft); border-color: var(--sov-danger); color: var(--sov-danger); }
.sov-banner-info { background: var(--sov-accent-soft); border-color: var(--sov-border-strong); color: var(--sov-ink); }
.sov-empty { text-align: center; padding: 36px 20px; color: var(--sov-ink-muted); border: 1px dashed var(--sov-border-strong); border-radius: 8px; background: var(--sov-bg-surface); }
.sov-checklist-row { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 10px 12px; border-bottom: 1px solid var(--sov-border); }
.sov-wizard-step { border: 1px solid var(--sov-border); border-radius: 8px; padding: 16px; background: var(--sov-bg-surface); }
.sov-drawer { position: fixed; top: 56px; right: 0; bottom: 0; width: min(520px, 94vw); background: var(--sov-bg-surface); border-left: 1px solid var(--sov-border-strong); box-shadow: var(--sov-shadow-md); padding: 18px; overflow-y: auto; z-index: 30; transform: translateX(110%); visibility: hidden; pointer-events: none; transition: transform 180ms ease-out, visibility 180ms ease-out; }
.sov-drawer[hidden] { display: block; }
.sov-drawer.sov-drawer-visible { transform: translateX(0); visibility: visible; pointer-events: auto; }
.sov-ai-drawer, .sov-ai-drawer[hidden] { display: flex; flex-direction: column; height: 100%; max-height: calc(100vh - 56px); overflow: hidden; }
.sov-ai-drawer .sov-drawer-head { flex-shrink: 0; }
.sov-ai-drawer-body { flex: 1; min-height: 0; overflow-y: auto; }
.sov-ai-drawer-composer { flex-shrink: 0; padding-top: 8px; border-top: 1px solid var(--sov-border); background: var(--sov-bg-surface); }
.sov-shortcut-bar { flex-shrink: 0; display: flex; flex-wrap: wrap; gap: 12px; padding: 6px 16px; font-size: 11.5px; color: var(--sov-ink-muted); background: var(--sov-bg-surface); border-top: 1px solid var(--sov-border); }
.sov-disclaimer-bar { flex-shrink: 0; padding: 6px 16px; font-size: 11.5px; color: var(--sov-ink-muted); background: var(--sov-bg-surface); border-top: 1px solid var(--sov-border); }
.sov-sidebar-footer { margin-top: auto; flex-shrink: 0; padding: 10px; border-top: 1px solid #241B35; }
.sov-support-info { margin: 0 0 10px; font-size: 12px; color: #E2DFEC; }
.sov-support-info pre { white-space: pre-wrap; user-select: all; padding: 8px; border: 1px solid #3B2667; border-radius: 6px; }
.sov-support-info button, .sov-support-info a { margin-right: 8px; color: #E2DFEC; }
.sov-license-billing { margin: 0; padding: 10px 0 0; border: none; font-size: 12px; color: #E2DFEC; }
.sov-license-billing-links { display: flex; flex-wrap: wrap; gap: 8px 12px; margin: 6px 0; }
.sov-license-billing-links a { color: #C9A24B; }
.sov-license-billing p { margin: 4px 0 0; opacity: .85; }
.sov-kbd { font-family: var(--sov-font-mono); padding: 1px 5px; border: 1px solid var(--sov-border-strong); border-radius: 4px; background: var(--sov-bg-subtle); color: var(--sov-ink); }
.sov-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 40px; padding: 9px 14px; border-radius: 6px; border: 1px solid var(--sov-border-strong); background: var(--sov-bg-surface); color: var(--sov-ink); font-size: 14.5px; font-weight: 500; cursor: pointer; text-decoration: none; }
.sov-btn[hidden] { display: none; }
.sov-btn:focus-visible, .sov-input:focus-visible, .sov-select:focus-visible { outline: 2px solid var(--sov-gold); outline-offset: 1px; }
.sov-btn-primary { background: var(--sov-accent); border-color: var(--sov-accent); color: #FFFFFF; }
[data-theme="dark"] .sov-btn-primary { color: #0C0C10; font-weight: 600; }
.sov-btn-primary:hover { background: var(--sov-accent-hover); }
.sov-btn-danger { background: var(--sov-danger); border-color: var(--sov-danger); color: #FFFFFF; }
.sov-input, .sov-select { min-height: 40px; padding: 8px 12px; border: 1px solid var(--sov-border-strong); border-radius: 6px; background: var(--sov-bg-surface); color: var(--sov-ink); font-size: 15px; font-family: inherit; }
.sov-h1 { margin: 0 0 4px; font-size: 22px; font-weight: 700; letter-spacing: -0.01em; }
.sov-row { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
.sov-stack { display: flex; flex-direction: column; gap: 12px; }
.sov-stack-sm { display: flex; flex-direction: column; gap: 6px; }
.sov-stack-sm[hidden] { display: none; }
.sov-form-narrow { max-width: 520px; }
.sov-full { width: 100%; margin-top: 4px; }
.sov-mb-sm { margin-bottom: 10px; }
.sov-mt-sm { margin-top: 8px; }
.sov-list { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 8px; min-width: 0; max-width: 100%; }
.sov-list li, .sov-source-item, .sov-source-name { overflow-wrap: anywhere; word-break: break-word; min-width: 0; }
.sov-check-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 8px 0; border-bottom: 1px solid var(--sov-border); }
@media (max-width: 1400px) { .sov-split { grid-template-columns: 1fr; } }
@media (max-width: 900px) { .sov-workspace { flex-direction: column; } .sov-sidebar { flex: 0 0 auto; width: 100%; height: auto; max-height: 40vh; overflow-x: hidden; overflow-y: auto; border-right: none; border-bottom: 1px solid #241B35; } .sov-sidebar-footer { padding: 3px 10px; display: flex; flex-wrap: wrap; align-items: center; gap: 2px 14px; }
  .sov-sidebar-footer .sov-support-info { margin: 3px 0; flex: 0 0 auto; }
  .sov-sidebar-footer .sov-support-info[open] { flex-basis: 100%; }
  .sov-sidebar-footer .sov-license-billing { margin: 2px 0; padding: 0; border: 0; display: flex; flex-wrap: wrap; align-items: center; gap: 2px 12px; flex: 1 1 600px; }
  .sov-sidebar-footer .sov-license-billing-links { margin: 0; gap: 4px 12px; }
  .sov-sidebar-footer .sov-license-billing { display: contents; }
  .sov-sidebar-footer .sov-license-billing p { order: 10; flex-basis: 100%; margin: 0; font-size: 11px; line-height: 1.3; }
  .sov-nav { flex: 0 0 auto; display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 3px; padding: 6px 8px; overflow: hidden; position: relative; }
  .sov-nav:has(.sov-nav-expand) { grid-template-columns: repeat(5, minmax(0, 1fr)); padding: 4px 8px; }
  .sov-nav-expand { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
  .sov-nav-more { order: 20; display: flex; align-items: center; justify-content: center; min-height: 30px; padding: 3px 5px; border: 1px solid var(--sov-border); border-radius: 6px; cursor: pointer; color: var(--sov-ink-2); font-size: 12px; text-align: center; background: rgba(255,255,255,.035); }
  .sov-nav-expand:focus-visible + .sov-nav-more { outline: 2px solid var(--sov-gold); outline-offset: 2px; }
  .sov-more-open, .sov-nav-expand:checked + .sov-nav-more .sov-more-closed { display: none; }
  .sov-nav-expand:checked + .sov-nav-more .sov-more-open { display: inline; }
  .sov-nav:not(:has(.sov-nav-expand:checked)) > a.sov-nav-secondary { display: none; }
  .sov-sidebar:has(.sov-nav-expand:not(:checked)) > .sov-sidebar-footer { display: none; }
  .sov-nav-group { position: absolute; width: 1px; height: 1px; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  .sov-nav a, .sov-nav button.sov-nav-item { width: 100%; min-width: 0; min-height: 28px; padding: 4px 5px; font-size: 12px; line-height: 1.2; justify-content: center; text-align: center; overflow-wrap: anywhere; gap: 3px; background: rgba(255,255,255,.035); }
  .sov-topbar { padding: 5px 12px; gap: 4px 10px; }
  .sov-topbar-left { flex: 0 0 auto; }
  .sov-topbar:has(#sov-theme-toggle) .sov-topbar-left { flex: 1 1 100%; padding-right: 100px; }
  .sov-topbar-right #sov-theme-toggle { position: absolute; top: 5px; right: 12px; }
  .sov-topbar-right { flex: 1 1 0; min-width: 0; }
  .sov-topbar-right { gap: 4px; flex: 1 1 100%; justify-content: flex-start; }
  .sov-topbar-right .sov-btn { min-height: 28px; padding: 3px 4px; font-size: 11px; white-space: nowrap; }
  .sov-topbar-right .sov-select { min-height: 28px; padding: 2px 6px; font-size: 12px; } .sov-split { grid-template-columns: 1fr; } }
.sov-main { transition: padding-right 180ms ease-out; }
body.sov-drawer-open .sov-main { padding-right: min(536px, 94vw); }

@media (min-width: 901px) { .sov-nav-expand, .sov-nav-more { display: none; } }
@media (max-width: 560px) { .sov-nav:has(.sov-nav-expand) { grid-template-columns: repeat(3, minmax(0, 1fr)); } .sov-topbar-right { flex-basis: 100%; } }
/* Flagship Round 7: tabular-nums on all numeric/date cells, dropzones, and interactive spotlight tutorial */
.sov-num, .sov-metric-val, .sov-date, time, .sov-mono { font-variant-numeric: tabular-nums; }
.sov-mono { font-family: var(--sov-font-mono); font-size: 12px; }
.sov-dropzone { border: 2px dashed var(--sov-border-strong); border-radius: 10px; padding: 16px; text-align: center; background: var(--sov-bg-subtle); color: var(--sov-ink-2); transition: border-color 140ms ease, background 140ms ease, box-shadow 140ms ease; }
.sov-dropzone:hover, .sov-dropzone-active { border-color: var(--sov-gold); background: var(--sov-accent-soft); }
.sov-dropzone-active { border-width: 3px; border-style: solid; box-shadow: 0 0 0 3px var(--sov-gold); color: var(--sov-ink); }
.sov-dropzone-active .sov-dropzone-label { font-weight: 700; color: var(--sov-ink); }
.sov-tutorial-backdrop { position: fixed; inset: 0; background: rgba(9, 9, 13, 0.72); z-index: 10000; display: flex; align-items: center; justify-content: center; padding: 20px; }
.sov-tutorial-backdrop[hidden] { display: none !important; }
.sov-tutorial-card { max-width: 520px; width: 100%; border-color: var(--sov-gold); box-shadow: var(--sov-shadow-md); }
.sov-tutorial-highlight { outline: 2px solid var(--sov-gold) !important; outline-offset: 3px; position: relative; z-index: 10001; }
@media print { html, body { height: auto; overflow: visible; } .sov-topbar, .sov-nav, .sov-sidebar, .sov-shortcut-bar, .sov-disclaimer-bar, .sov-drawer { display: none !important; } .sov-shell, .sov-workspace, .sov-main { display: block; height: auto; overflow: visible; } .sov-card { box-shadow: none; break-inside: avoid; } }
.sov-main > * { min-width: 0; max-width: 100%; flex-shrink: 0; }
.sov-terms-box, .sov-main pre { box-sizing: border-box; max-width: 100%; white-space: pre-wrap; overflow-wrap: anywhere; }
.sov-terms-box { max-height: 320px; overflow: auto; padding: 12px; border: 1px solid var(--sov-border); border-radius: 6px; }
.sov-forensic-pre { white-space: pre-wrap; overflow-wrap: anywhere; max-width: 100%; }
`;

/** Returns the complete offline Sovereign UI CSS string (theme vars + components + print). */
const TERMS_MODAL_CSS =
  '.sov-terms-backdrop{position:fixed;inset:0;background:rgba(18,17,24,0.40);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px;}' +
  '.sov-terms-dialog{max-width:680px;width:100%;max-height:90vh;overflow:auto;}' +
  '.sov-terms-pre{white-space:pre-wrap;font-size:12px;max-height:240px;overflow:auto;padding:12px;border:1px solid var(--sov-border);border-radius:6px;}' +
  '.sov-flex-1{flex:1;}' +
  '.sov-chat-history{display:flex;flex-direction:column;gap:8px;padding:8px;border:1px solid var(--sov-border);border-radius:6px;background:var(--sov-bg-subtle);}' +
  '.sov-chat-history:empty{display:none;}' +
  '.sov-chat-turn{font-size:13px;color:var(--sov-ink);display:flex;flex-direction:column;gap:6px;}' +
  '.sov-chat-bubble{padding:8px 10px;border-radius:8px;max-width:92%;border:1px solid var(--sov-border);}' +
  '.sov-chat-bubble p{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;}' +
  '.sov-chat-user{align-self:flex-end;background:var(--sov-bg-elevated, var(--sov-bg-subtle));}' +
  '.sov-chat-assistant{align-self:flex-start;background:var(--sov-bg);}' +
  '.sov-help-wiki-card{min-width:0;max-width:100%;}' +
  '.sov-help-wiki-card ul{margin:8px 0 0;padding-left:18px;}' +
  '.sov-help-wiki-card li,.sov-help-wiki-bullet{white-space:normal;overflow:visible;text-overflow:clip;overflow-wrap:anywhere;word-break:break-word;}' +
  '.sov-printer-preview{max-width:340px;border:1px solid var(--sov-border);border-radius:6px;overflow:hidden;background:#fff;}' +
  '.sov-dup-banner{margin-top:8px;}' +
  '.sov-guide-list{list-style:none;padding:0;margin:0;display:flex;flex-direction:column;gap:12px;}' +
  '.sov-guide-step{padding:10px;border:1px solid var(--sov-border);border-radius:6px;}' +
  '.sov-guide-prompts{flex-wrap:wrap;margin:8px 0;}' +
  '.sov-byok-details{margin:8px 0 12px;padding:8px;border:1px solid var(--sov-border);border-radius:6px;}' +
  '.sov-byok-summary{cursor:pointer;font-weight:600;background:none;border:none;padding:0;color:inherit;font:inherit;text-align:left;}' +
  '.sov-byok-panel{display:grid;grid-template-rows:0fr;transition:grid-template-rows 180ms ease-out;}' +
  '.sov-byok-details.sov-byok-open .sov-byok-panel{grid-template-rows:1fr;}' +
  '.sov-byok-panel-inner{overflow:hidden;min-height:0;}' +
  '.sov-byok-status{margin-bottom:8px;}' +
  '.sov-byok-help{font-size:14px;line-height:1.5;color:var(--sov-ink);margin:8px 0;}';

/** Builds the complete zero-dependency Sovereign UI Design System stylesheet. */
export function buildDesignSystemCss(): string {
  return `${buildThemeCssVars()}\n${CORE_CSS.trim()}\n`;
}
