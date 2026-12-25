/**
 * Prototype-safe HTML/attribute escaping and href sanitization for Sovereign UI primitives
 * (FM-016, FM-026). Zero domain imports.
 */

const HTML_ESCAPE_MAP: ReadonlyMap<string, string> = new Map([
  ['&', '&amp;'],
  ['<', '&lt;'],
  ['>', '&gt;'],
  ['"', '&quot;'],
  ["'", '&#39;'],
]);

/** Escapes all HTML-significant characters in untrusted text. */
export function escapeHtml(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i] ?? '';
    out += HTML_ESCAPE_MAP.get(ch) ?? ch;
  }
  return out;
}

/**
 * Sanitizes an href attribute so only safe in-app hash anchors (#...) or root-relative
 * paths (/...) are emitted. Blocks javascript:, data:, vbscript:, and external URLs.
 */
export function sanitizeHref(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('#') || (trimmed.startsWith('/') && !trimmed.startsWith('//'))) {
    return escapeHtml(trimmed);
  }
  return '#';
}
