/**
 * Pure HTML escaping, strict CSP constants, ADR 0010 relative hash-link builders,
 * and self-contained offline document shell (zero external network calls or CDNs).
 */

import { renderSovereignEmblemSvg, SOVEREIGN_DARK_TOKENS, SOVEREIGN_LIGHT_TOKENS } from '../ui/design-system/index.ts';

/** Strict Content-Security-Policy blocking all scripts and external network loads. */
const HEADER_EMBLEM_SIZE = 22;

export const VIEWER_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:";

const HTML_ESCAPE_MAP: ReadonlyMap<string, string> = new Map([
  ['&', '&amp;'],
  ['<', '&lt;'],
  ['>', '&gt;'],
  ['"', '&quot;'],
  ["'", '&#39;'],
  ['`', '&#96;'],
]);

/** Escapes all HTML-significant characters to prevent XSS in text and attribute contexts. */
export function escapeHtml(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i] ?? '';
    out += HTML_ESCAPE_MAP.get(ch) ?? ch;
  }
  return out;
}

/** Sanitizes an identifier into a safe, deterministic HTML id/hash token. */
export function safeAnchorToken(raw: string): string {
  return raw.replace(/[^A-Za-z0-9_-]/g, '_');
}

/** Builds a relative hash link (`#...`) per ADR 0010. */
export function hashLink(targetId: string, label: string, cssClass = 'ref'): string {
  return `<a class="${escapeHtml(cssClass)}" href="#${escapeHtml(targetId)}">${escapeHtml(label)}</a>`;
}

/** Builds a safe HTML table from pre-rendered cell strings. */
export function htmlTable(headers: readonly string[], rows: readonly (readonly string[])[]): string {
  const th = headers.map((h) => `<th>${escapeHtml(h)}</th>`).join('');
  const body = rows.length === 0
    ? `<tr><td colspan="${headers.length}" class="muted">None</td></tr>`
    : rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('');
  return `<table><thead><tr>${th}</tr></thead><tbody>${body}</tbody></table>`;
}

const VIEWER_CSS = `
  :root { color-scheme: light; font-family: system-ui, -apple-system, sans-serif; }
  body { margin: 0; background: ${SOVEREIGN_LIGHT_TOKENS.bgCanvas}; color: ${SOVEREIGN_LIGHT_TOKENS.inkPrimary}; line-height: 1.5; font-size: 15px; }
  header { background: ${SOVEREIGN_DARK_TOKENS.bgCanvas}; color: ${SOVEREIGN_DARK_TOKENS.inkPrimary}; border-bottom: 2px solid ${SOVEREIGN_DARK_TOKENS.gold}; padding: 14px 24px; display: flex; gap: 16px; align-items: center; flex-wrap: wrap; }
  .sov-brand { display: inline-flex; align-items: center; gap: 10px; }
  header h1 { margin: 0; font-size: 1.1rem; font-weight: 600; }
  nav { display: flex; gap: 14px; flex-wrap: wrap; }
  nav a { color: ${SOVEREIGN_DARK_TOKENS.gold}; text-decoration: none; font-size: 0.92rem; font-weight: 500; }
  nav a:hover { text-decoration: underline; }
  main { max-width: 1180px; margin: 20px auto; padding: 0 20px 48px; }
  section { background: ${SOVEREIGN_LIGHT_TOKENS.bgSurface}; border: 1px solid ${SOVEREIGN_LIGHT_TOKENS.border}; border-radius: 8px; padding: 16px 20px; margin-bottom: 20px; }
  h2 { margin-top: 0; font-size: 1.1rem; border-bottom: 1px solid ${SOVEREIGN_LIGHT_TOKENS.border}; padding-bottom: 6px; color: ${SOVEREIGN_LIGHT_TOKENS.accent}; }
  table { width: 100%; border-collapse: collapse; font-size: 0.9rem; margin-top: 8px; }
  th, td { text-align: left; padding: 7px 10px; border-bottom: 1px solid ${SOVEREIGN_LIGHT_TOKENS.border}; vertical-align: top; }
  th { background: ${SOVEREIGN_LIGHT_TOKENS.bgSubtle}; font-weight: 600; }
  .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .ref { color: ${SOVEREIGN_LIGHT_TOKENS.accent}; text-decoration: none; font-family: ui-monospace, monospace; font-size: 0.85rem; }
  .ref:hover { text-decoration: underline; }
  .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 0.78rem; font-weight: 600; }
  .ok { background: ${SOVEREIGN_LIGHT_TOKENS.okSoft}; color: ${SOVEREIGN_LIGHT_TOKENS.ok}; }
  .warn { background: ${SOVEREIGN_LIGHT_TOKENS.warnSoft}; color: ${SOVEREIGN_LIGHT_TOKENS.warn}; }
  .high { background: ${SOVEREIGN_LIGHT_TOKENS.dangerSoft}; color: ${SOVEREIGN_LIGHT_TOKENS.danger}; }
  .muted { color: ${SOVEREIGN_LIGHT_TOKENS.inkMuted}; }
  .src-doc { border: 1px solid ${SOVEREIGN_LIGHT_TOKENS.borderStrong}; border-radius: 6px; margin-top: 12px; overflow: hidden; }
  .src-head { background: ${SOVEREIGN_LIGHT_TOKENS.bgSubtle}; padding: 8px 12px; font-family: ui-monospace, monospace; font-size: 0.85rem; }
  .src-line { font-family: ui-monospace, monospace; font-size: 0.82rem; padding: 1px 10px; white-space: pre-wrap; word-break: break-all; }
  .src-line.cited { background: ${SOVEREIGN_LIGHT_TOKENS.warnSoft}; border-left: 3px solid ${SOVEREIGN_LIGHT_TOKENS.gold}; }
`;

/** Wraps rendered sections into a complete, self-contained HTML5 document. */
export function wrapViewerDocument(title: string, sectionsHtml: string): string {
  const nav = [
    hashLink('dashboard', 'Dashboard', 'nav-link'),
    hashLink('tb', 'Trial Balance', 'nav-link'),
    hashLink('statements', 'Statements', 'nav-link'),
    hashLink('gl', 'General Ledger', 'nav-link'),
    hashLink('review-queue', 'Review Queue', 'nav-link'),
    hashLink('sources', 'Source Documents', 'nav-link'),
  ].join(' ');
  return [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${escapeHtml(VIEWER_CSP)}">`,
    `<title>${escapeHtml(title)} — Sovereign Accounting Viewer</title>`,
    `<style>${VIEWER_CSS}</style>`,
    '</head>',
    '<body>',
    `<header><div class="sov-brand">${renderSovereignEmblemSvg(HEADER_EMBLEM_SIZE)}<h1>${escapeHtml(title)}</h1></div><nav>${nav}</nav></header>`,
    `<main>${sectionsHtml}</main>`,
    '</body>',
    '</html>',
  ].join('\n');
}
