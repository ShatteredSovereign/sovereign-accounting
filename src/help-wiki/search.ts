/**
 * Deterministic offline BM25/TF-IDF semantic search over the isolated Help Wiki.
 * Zero access to client ledgers, workpapers, filesystem, or client RAG indexes.
 */
import { HELP_ARTICLES_PART_1 } from './articles-part1.ts';
import { HELP_ARTICLES_PART_2 } from './articles-part2.ts';
import { HELP_WIKI_SYNONYMS } from './synonyms.ts';
import type {
  HelpWikiArticle,
  HelpWikiCategory,
  HelpWikiSearchHit,
  HelpWikiSearchResult,
} from './types.ts';

const ALL_ARTICLES: readonly HelpWikiArticle[] = [...HELP_ARTICLES_PART_1, ...HELP_ARTICLES_PART_2];
const MAX_QUERY_CHARS = 512;
const DEFAULT_SEARCH_LIMIT = 5;
const MAX_SEARCH_LIMIT = 20;
const BM25_K1 = 1.5;
const BM25_B = 0.75;
const TITLE_WEIGHT = 3;
const KEYWORD_WEIGHT = 2.5;
const SUMMARY_WEIGHT = 1.5;
const DIRECT_TERM_WEIGHT = 1;
const SYNONYM_TERM_WEIGHT = 0.6;
const SCORE_PRECISION = 1000;

interface IndexedDoc {
  readonly article: HelpWikiArticle;
  readonly termFreqs: ReadonlyMap<string, number>;
  readonly docLength: number;
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9-]+/)
    .map((t) => t.replace(/^-+|-+$/g, ''))
    .filter((t) => t.length >= 2);
}

function addWeightedTokens(counts: Map<string, number>, text: string, weight: number): number {
  const tokens = tokenize(text);
  for (const token of tokens) {
    counts.set(token, (counts.get(token) ?? 0) + weight);
  }
  return tokens.length * weight;
}

function buildIndex(articles: readonly HelpWikiArticle[]): {
  docs: readonly IndexedDoc[];
  docFreq: ReadonlyMap<string, number>;
  avgDocLen: number;
} {
  const docs: IndexedDoc[] = [];
  const docFreq = new Map<string, number>();
  let totalLen = 0;

  for (const article of articles) {
    const counts = new Map<string, number>();
    let len = 0;
    len += addWeightedTokens(counts, article.title, TITLE_WEIGHT);
    len += addWeightedTokens(counts, article.keywords.join(' '), KEYWORD_WEIGHT);
    len += addWeightedTokens(counts, article.summary, SUMMARY_WEIGHT);
    len += addWeightedTokens(counts, article.bodyMarkdown, DIRECT_TERM_WEIGHT);
    totalLen += len;
    for (const term of counts.keys()) {
      docFreq.set(term, (docFreq.get(term) ?? 0) + 1);
    }
    docs.push({ article, termFreqs: counts, docLength: len });
  }
  const avgDocLen = docs.length > 0 ? totalLen / docs.length : 1;
  return { docs, docFreq, avgDocLen };
}

const WIKI_INDEX = buildIndex(ALL_ARTICLES);

function addSynonyms(weights: Map<string, number>, token: string): void {
  const syns = HELP_WIKI_SYNONYMS.get(token);
  if (syns === undefined) return;
  for (const syn of syns) {
    if (!weights.has(syn)) weights.set(syn, SYNONYM_TERM_WEIGHT);
  }
}

function expandQueryTerms(query: string): Map<string, number> {
  const weights = new Map<string, number>();
  for (const token of tokenize(query.slice(0, MAX_QUERY_CHARS))) {
    weights.set(token, DIRECT_TERM_WEIGHT);
    addSynonyms(weights, token);
  }
  return weights;
}

function scoreDoc(doc: IndexedDoc, termWeights: ReadonlyMap<string, number>): { score: number; matched: string[] } {
  const totalDocs = WIKI_INDEX.docs.length;
  let score = 0;
  const matched: string[] = [];

  for (const [term, qWeight] of termWeights.entries()) {
    const tf = doc.termFreqs.get(term);
    if (tf === undefined || tf <= 0) continue;
    const df = WIKI_INDEX.docFreq.get(term) ?? 0;
    const idf = Math.log(1 + (totalDocs - df + 0.5) / (df + 0.5));
    const norm = tf * (BM25_K1 + 1) / (tf + BM25_K1 * (1 - BM25_B + BM25_B * (doc.docLength / WIKI_INDEX.avgDocLen)));
    score += idf * norm * qWeight;
    matched.push(term);
  }
  return { score: Math.round(score * SCORE_PRECISION) / SCORE_PRECISION, matched };
}

function clampLimit(limit?: number): number {
  if (limit === undefined || !Number.isFinite(limit) || limit <= 0) return DEFAULT_SEARCH_LIMIT;
  return Math.min(Math.floor(limit), MAX_SEARCH_LIMIT);
}

/** Lists all built-in Help Wiki articles, optionally filtered by category. */
export function listHelpArticles(category?: HelpWikiCategory): readonly HelpWikiArticle[] {
  if (category === undefined) return ALL_ARTICLES;
  return ALL_ARTICLES.filter((a) => a.category === category);
}

/** Looks up a built-in Help Wiki article by slug or ID (case-insensitive). */
export function getHelpArticle(slugOrId: string): HelpWikiArticle | null {
  const needle = slugOrId.trim().toLowerCase();
  if (needle.length === 0) return null;
  return ALL_ARTICLES.find((a) => a.slug.toLowerCase() === needle || a.id.toLowerCase() === needle) ?? null;
}

/**
 * Searches the isolated offline Help Wiki using deterministic BM25 + accounting synonym expansion.
 * Strictly isolated: never reads client ledgers, workpapers, or client RAG indexes.
 */
export function searchHelpWiki(query: string, limit?: number): HelpWikiSearchResult {
  const trimmed = query.trim().slice(0, MAX_QUERY_CHARS);
  const termWeights = expandQueryTerms(trimmed);
  const expandedTerms = [...termWeights.keys()];
  const maxHits = clampLimit(limit);

  if (expandedTerms.length === 0) {
    return { query: trimmed, expandedTerms: [], totalArticles: ALL_ARTICLES.length, hits: [], isolated: true };
  }

  const hits: HelpWikiSearchHit[] = [];
  for (const doc of WIKI_INDEX.docs) {
    const { score, matched } = scoreDoc(doc, termWeights);
    if (score > 0) {
      hits.push({
        article: doc.article,
        score,
        matchedTerms: matched,
        snippet: doc.article.summary,
      });
    }
  }
  hits.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.article.slug.localeCompare(b.article.slug)));
  return {
    query: trimmed,
    expandedTerms,
    totalArticles: ALL_ARTICLES.length,
    hits: hits.slice(0, maxHits),
    isolated: true,
  };
}
