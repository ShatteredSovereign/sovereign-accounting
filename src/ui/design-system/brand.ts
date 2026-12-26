/**
 * Standalone public Sovereign geometric 4-pointed Crown SVG emblem and wordmark.
 */
import { escapeHtml } from './escape.ts';

const DEFAULT_EMBLEM_SIZE = 28;
const MIN_EMBLEM_SIZE = 16;
const MAX_EMBLEM_SIZE = 128;

/** Public Sovereign suite brand constants. */
export const SOVEREIGN_BRAND = {
  suiteName: 'Sovereign',
  emblem: 'crown',
  tagline: 'Local-first. Open-source. Zero lock-in.',
} as const;

/** Renders the standalone crisp 4-pointed Sovereign Crown inline SVG emblem. */
export function renderSovereignEmblemSvg(size = DEFAULT_EMBLEM_SIZE): string {
  const clamped = Number.isFinite(size)
    ? Math.max(MIN_EMBLEM_SIZE, Math.min(MAX_EMBLEM_SIZE, Math.round(size)))
    : DEFAULT_EMBLEM_SIZE;
  const s = String(clamped);
  return [
    `<svg class="sov-emblem" width="${s}" height="${s}" viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">`,
    '<rect x="2" y="2" width="28" height="28" rx="6" fill="#13131A" stroke="#3B2667" stroke-width="1.5"/>',
    '<path d="M8.4 21.2L6.5 13.4L10.4 17.2L13.3 10.2L16 15.8L18.7 10.2L21.6 17.2L25.5 13.4L23.6 21.2H8.4Z" fill="#C9A24B"/>',
    '<circle cx="6.5" cy="12.4" r="1.1" fill="#D4AF37"/>',
    '<circle cx="13.3" cy="9.2" r="1.15" fill="#D4AF37"/>',
    '<circle cx="18.7" cy="9.2" r="1.15" fill="#D4AF37"/>',
    '<circle cx="25.5" cy="12.4" r="1.1" fill="#D4AF37"/>',
    '<path d="M16 5.6L17.05 8.1A1.1 1.1 0 1 1 14.95 8.1Z" fill="#D4AF37"/>',
    '<rect x="8.4" y="22.1" width="15.2" height="3.1" rx="0.9" fill="#C9A24B" stroke="#D4AF37" stroke-width="0.6"/>',
    '<circle cx="12" cy="23.65" r="0.85" fill="#D4AF37"/>',
    '<circle cx="16" cy="23.65" r="0.85" fill="#D4AF37"/>',
    '<circle cx="20" cy="23.65" r="0.85" fill="#D4AF37"/>',
    '</svg>',
  ].join('');
}

/** Renders the Sovereign Crown emblem paired with a product title wordmark. */
export function renderSovereignWordmark(productTitle: string): string {
  return `<span class="sov-wordmark">${renderSovereignEmblemSvg()}<span><strong>${escapeHtml(productTitle)}</strong></span></span>`;
}
