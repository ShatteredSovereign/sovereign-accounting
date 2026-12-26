/**
 * /help UI screen: Isolated Offline Semantic Help Wiki with instant client-side search.
 * Strictly isolated — never touches client ledgers, workpapers, or client RAG indexes.
 */
import { listHelpArticles, type HelpWikiArticle } from '../../help-wiki/index.ts';
import { escapeHtml, renderBadge, renderCard } from '../design-system/index.ts';

function renderArticleItem(a: HelpWikiArticle): string {
  return [
    `<article class="sov-card sov-mt-sm" data-testid="help-article-${escapeHtml(a.slug)}">`,
    `<div class="sov-row"><strong>${escapeHtml(a.id)} · ${escapeHtml(a.title)}</strong> ${renderBadge(a.category, 'accent')}</div>`,
    `<p class="sov-metric-sub">${escapeHtml(a.summary)}</p>`,
    `<button type="button" class="sov-btn" data-action="help-read" data-slug="${escapeHtml(a.slug)}" data-testid="btn-help-read-${escapeHtml(a.slug)}">Read Guide</button>`,
    '</article>',
  ].join('');
}

/** Renders the isolated Offline Help Wiki screen at `/help`. */
export function renderHelpWikiScreen(): string {
  const articles = listHelpArticles();
  const listHtml = articles
    .map(renderArticleItem)
    .join('\n');

  const searchCard = renderCard({
    title: `Offline Semantic Help Wiki (${String(articles.length)} built-in guides)`,
    actionsHtml: renderBadge('Strictly Isolated · Zero Client Data', 'ok'),
    bodyHtml: [
      '<p class="sov-metric-sub">Search plain-English CPA &amp; small-business guides offline with accounting synonym matching (try <code>deleted file</code>, <code>quickbooks</code>, <code>7216</code>, <code>ransomware</code>, or <code>2fa</code>).</p>',
      '<div class="sov-row sov-mt-sm">',
      '<input id="sov-help-query" data-testid="help-search-input" class="sov-input sov-full" placeholder="Search offline help guides..." />',
      '<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-help-search" data-action="help-search">Search</button>',
      '</div>',
      '<div id="sov-help-results" data-testid="help-search-results" class="sov-mt-sm" role="region" aria-live="polite"></div>',
      '<div id="sov-help-reader" data-testid="help-article-reader" class="sov-mt-sm"></div>',
    ].join(''),
  });

  return [
    '<div data-testid="help-wiki-screen"><h1 class="sov-h1">Offline Help Wiki</h1><p class="sov-metric-sub">Deterministic offline BM25 search with zero access to client ledgers, workpapers, or client RAG indexes.</p></div>',
    searchCard,
    `<section data-testid="help-articles-list">${listHtml}</section>`,
  ].join('\n');
}
