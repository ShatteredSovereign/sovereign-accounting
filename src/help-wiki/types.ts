/**
 * Isolated Offline Semantic Help Wiki types.
 * Strict isolation invariant: this module never touches client ledgers, SQLite files,
 * workpapers, or client RAG indexes — it searches only the built-in static CPA &
 * small-business knowledge base.
 */

/** Category for a built-in help wiki article. */
export type HelpWikiCategory =
  | 'getting-started'
  | 'backup-recovery'
  | 'firm-operations'
  | 'security-compliance'
  | 'ai-privacy'
  | 'printing-exports';

/** Built-in static plain-English help article. */
export interface HelpWikiArticle {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly category: HelpWikiCategory;
  readonly summary: string;
  readonly keywords: readonly string[];
  readonly bodyMarkdown: string;
}

/** Ranked search hit returned by `searchHelpWiki`. */
export interface HelpWikiSearchHit {
  readonly article: HelpWikiArticle;
  readonly score: number;
  readonly matchedTerms: readonly string[];
  readonly snippet: string;
}

/** Deterministic BM25/TF-IDF search result for the isolated help wiki. */
export interface HelpWikiSearchResult {
  readonly query: string;
  readonly expandedTerms: readonly string[];
  readonly totalArticles: number;
  readonly hits: readonly HelpWikiSearchHit[];
  /** Always true: guarantees zero access to client ledgers, workpapers, or RAG indexes. */
  readonly isolated: true;
}
