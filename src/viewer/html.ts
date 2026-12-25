/**
 * Pure HTML escaping, strict CSP constants, ADR 0010 relative hash-link builders,
 * and self-contained offline document shell (zero external network calls or CDNs).
 */

/** Strict Content-Security-Policy blocking all scripts and external network loads. */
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
  body { margin: 0; background: #f8fafc; color: #0f172a; line-height: 1.45; }
  header { background: #0f172a; color: #f8fafc; padding: 14px 24px; display: flex; gap: 16px; align-items: center; flex-wrap: wrap; }
  header h1 { margin: 0; font-size: 1.1rem; }
  nav { display: flex; gap: 12px; flex-wrap: wrap; }
  nav a { color: #93c5fd; text-decoration: none; font-size: 0.9rem; }
  nav a:hover { text-decoration: underline; }
  main { max-width: 1180px; margin: 20px auto; padding: 0 20px 48px; }
  section { background: #fff; border: 1px solid #e2e8f0; border-radius: 8px; padding: 16px 20px; margin-bottom: 20px; }
  h2 { margin-top: 0; font-size: 1.1rem; border-bottom: 1px solid #e2e8f0; padding-bottom: 6px; }
  table { width: 100%; border-collapse: collapse; font-size: 0.88rem; margin-top: 8px; }
  th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid #e2e8f0; vertical-align: top; }
  th { background: #f1f5f9; font-weight: 600; }
  .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .ref { color: #1d4ed8; text-decoration: none; font-family: ui-monospace, monospace; font-size: 0.85rem; }
  .ref:hover { text-decoration: underline; }
  .badge { display: inline-block; padding: 2px 7px; border-radius: 4px; font-size: 0.78rem; font-weight: 600; }
  .ok { background: #dcfce7; color: #166534; }
  .warn { background: #fef3c7; color: #92400e; }
  .high { background: #fee2e2; color: #991b1b; }
  .muted { color: #64748b; }
  .src-doc { border: 1px solid #cbd5e1; border-radius: 6px; margin-top: 12px; overflow: hidden; }
  .src-head { background: #f1f5f9; padding: 8px 12px; font-family: ui-monospace, monospace; font-size: 0.85rem; }
  .src-line { font-family: ui-monospace, monospace; font-size: 0.82rem; padding: 1px 10px; white-space: pre-wrap; word-break: break-all; }
  .src-line.cited { background: #fef9c3; border-left: 3px solid #ca8a04; }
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
    `<header><h1>${escapeHtml(title)}</h1><nav>${nav}</nav></header>`,
    `<main>${sectionsHtml}</main>`,
    '</body>',
    '</html>',
  ].join('\n');
}
