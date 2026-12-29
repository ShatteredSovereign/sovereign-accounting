/**
 * /help UI screen: Isolated Offline Semantic Help Wiki with instant client-side search.
 * Strictly isolated — never touches client ledgers, workpapers, or client RAG indexes.
 */
import { listHelpArticles, type HelpWikiArticle } from '../../help-wiki/index.ts';
import { escapeHtml, renderBadge, renderCard } from '../design-system/index.ts';

const CATEGORY_LABELS: Record<HelpWikiArticle['category'], string> = {
  'getting-started': 'Getting started',
  'backup-recovery': 'Backup and recovery',
  'firm-operations': 'Firm operations',
  'security-compliance': 'Security and compliance',
  'ai-privacy': 'AI and privacy',
  'printing-exports': 'Printing and exports',
};

function renderArticleItem(a: HelpWikiArticle): string {
  return [
    `<article class="sov-card sov-mt-sm" data-testid="help-article-${escapeHtml(a.slug)}">`,
    `<div class="sov-row"><strong>${escapeHtml(a.title)}</strong> ${renderBadge(CATEGORY_LABELS[a.category], 'accent')}</div>`,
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
    title: `Help guides (${String(articles.length)})`,
    actionsHtml: renderBadge('Does not use client data', 'ok'),
    bodyHtml: [
      '<p class="sov-metric-sub">Search accounting and small-business guides without an internet connection. Try searching for a deleted file, QuickBooks, or backups.</p>',
      '<div class="sov-row sov-mt-sm">',
      '<input id="sov-help-query" data-testid="help-search-input" class="sov-input sov-full" placeholder="Search offline help guides..." />',
      '<button type="button" class="sov-btn sov-btn-primary" data-testid="btn-help-search" data-action="help-search">Search</button>',
      '</div>',
      '<div id="sov-help-results" data-testid="help-search-results" class="sov-mt-sm" role="region" aria-live="polite"></div>',
      '<div id="sov-help-reader" data-testid="help-article-reader" class="sov-mt-sm"></div>',
    ].join(''),
  });

  return [
    '<div data-testid="help-wiki-screen"><h1 class="sov-h1">Help</h1><p class="sov-metric-sub">Search the built-in help without sending any information online.</p></div>',
    searchCard,
    `<section data-testid="help-articles-list">${listHtml}</section>`,
  ].join('\n');
}
