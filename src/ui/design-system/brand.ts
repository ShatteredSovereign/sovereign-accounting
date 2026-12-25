/**
 * Standalone public Sovereign geometric Crown SVG emblem and wordmark.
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

/** Renders the standalone minimal geometric Sovereign Crown inline SVG emblem. */
export function renderSovereignEmblemSvg(size = DEFAULT_EMBLEM_SIZE): string {
  const clamped = Number.isFinite(size)
    ? Math.max(MIN_EMBLEM_SIZE, Math.min(MAX_EMBLEM_SIZE, Math.round(size)))
    : DEFAULT_EMBLEM_SIZE;
  const s = String(clamped);
  return [
    `<svg class="sov-emblem" width="${s}" height="${s}" viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">`,
    '<rect x="2" y="2" width="28" height="28" rx="6" fill="#13131A" stroke="#3B2667" stroke-width="1.5"/>',
    '<path d="M7.5 21.5L9.5 11.5L13.5 15.5L16 9.5L18.5 15.5L22.5 11.5L24.5 21.5H7.5Z" fill="#C9A24B"/>',
    '<rect x="7.5" y="22.8" width="17" height="1.8" rx="0.9" fill="#D4AF37"/>',
    '</svg>',
  ].join('');
}

/** Renders the Sovereign Crown emblem paired with a product title wordmark. */
export function renderSovereignWordmark(productTitle: string): string {
  return `<span class="sov-wordmark">${renderSovereignEmblemSvg()}<span><strong>${escapeHtml(productTitle)}</strong></span></span>`;
}
