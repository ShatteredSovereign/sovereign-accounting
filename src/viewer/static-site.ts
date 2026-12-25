/**
 * Self-contained offline HTML viewer generator and automated ADR 0010 link-checker.
 */
import type { Books } from '../core/books.ts';
import { wrapViewerDocument } from './html.ts';
import {
  renderDashboardSection,
  renderGeneralLedgerSection,
  renderReviewQueueSection,
  renderSourcesSection,
  renderStatementsSection,
  renderTrialBalanceSection,
} from './render-sections.ts';

/** Options for static viewer generation. */
export interface ViewerRenderOptions {
  readonly asOf?: string;
}

/** Result of checking every internal and external link in a rendered viewer HTML document. */
export interface HtmlLinkCheckResult {
  readonly ok: boolean;
  readonly totalLinks: number;
  readonly brokenAnchors: readonly string[];
  readonly forbiddenLinks: readonly string[];
}

/** Generates a complete, offline-browsable, read-only HTML viewer document for Books. */
export function buildStaticViewerHtml(books: Books, options: ViewerRenderOptions = {}): string {
  const sections = [
    renderDashboardSection(books),
    renderTrialBalanceSection(books, options.asOf),
    renderStatementsSection(books, options.asOf),
    renderGeneralLedgerSection(books),
    renderReviewQueueSection(books),
    renderSourcesSection(books),
  ].join('\n');
  return wrapViewerDocument(books.status().name, sections);
}

function collectHtmlIds(html: string): ReadonlySet<string> {
  const ids = new Set<string>();
  const idRe = /\bid="([^"]+)"/g;
  for (let m = idRe.exec(html); m !== null; m = idRe.exec(html)) {
    if (m[1] !== undefined) ids.add(m[1]);
  }
  return ids;
}

function collectHtmlHrefs(html: string): readonly string[] {
  const hrefs: string[] = [];
  const hrefRe = /\bhref="([^"]+)"/g;
  for (let m = hrefRe.exec(html); m !== null; m = hrefRe.exec(html)) {
    hrefs.push(m[1] ?? '');
  }
  return hrefs;
}

/**
 * Verifies ADR 0010 invariants on rendered HTML:
 * - Every `href="#id"` resolves to an existing `id="..."` in the document.
 * - Zero external (`http:`, `https:`, `file:`, `javascript:`) or parent-traversal (`..`) links.
 */
export function checkHtmlLinks(html: string): HtmlLinkCheckResult {
  const ids = collectHtmlIds(html);
  const hrefs = collectHtmlHrefs(html);
  const brokenAnchors = hrefs.filter((h) => h.startsWith('#') && !ids.has(h.slice(1)));
  const forbiddenLinks = hrefs.filter((h) => !h.startsWith('#'));
  return {
    ok: brokenAnchors.length === 0 && forbiddenLinks.length === 0,
    totalLinks: hrefs.length,
    brokenAnchors,
    forbiddenLinks,
  };
}
