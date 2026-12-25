/**
 * Zero-dependency hybrid BM25 + exact-phrase client binder retrieval honoring sovereign-rag.
 * Every indexed chunk carries sourceFile, sha256, pageOrSheet, and sanitizedText provenance (FM-020).
 */
import type { Books } from '../core/books.ts';
import { sha256, toHex } from '../core/hash.ts';
import { scanUntrustedText } from '../security/sanitizer.ts';

const BM25_K1 = 1.5;
const BM25_B = 0.75;
const EXACT_PHRASE_BONUS = 3.0;
const COVERAGE_BONUS = 1.5;
const DEFAULT_CHUNK_CHARS = 600;
const DEFAULT_LIMIT = 10;
const SNIPPET_MAX_CHARS = 180;
const SNIPPET_LEAD_CHARS = 50;

/** Input document added to a ClientBinderIndex. */
export interface BinderDocumentInput {
  readonly docId: string;
  readonly sourceFile: string;
  readonly sha256?: string;
  readonly pageOrSheet: string;
  readonly kind: string;
  readonly text: string;
}

/** One grounded search hit returned by ClientBinderIndex.search. */
export interface BinderSearchHit {
  readonly docId: string;
  readonly sourceFile: string;
  readonly sha256: string;
  readonly pageOrSheet: string;
  readonly kind: string;
  readonly chunkIndex: number;
  readonly snippet: string;
  readonly score: number;
  readonly matchedTerms: readonly string[];
}

interface IndexedChunk {
  readonly docId: string;
  readonly sourceFile: string;
  readonly sha256: string;
  readonly pageOrSheet: string;
  readonly kind: string;
  readonly chunkIndex: number;
  readonly text: string;
  readonly lowerText: string;
  readonly termFreqs: ReadonlyMap<string, number>;
  readonly tokenCount: number;
}

/** Normalizes text into lowercase alphanumeric search tokens. */
export function tokenizeBinderText(text: string): string[] {
  const matches = text.toLowerCase().match(/[a-z0-9]{2,}/g);
  return matches === null ? [] : matches;
}

function appendParagraph(chunks: string[], current: string, para: string, maxChars: number): string {
  if (current.length > 0 && current.length + para.length + 1 > maxChars) {
    chunks.push(current);
    return para;
  }
  return current === '' ? para : `${current}\n${para}`;
}

function splitIntoChunks(text: string, maxChars: number): string[] {
  const paragraphs = text.trim().split(/\n{2,}/).map((p) => p.trim()).filter((p) => p !== '');
  const chunks: string[] = [];
  let current = '';
  for (const para of paragraphs) {
    current = appendParagraph(chunks, current, para, maxChars);
  }
  if (current !== '') chunks.push(current);
  return chunks;
}

function buildTermFreqs(tokens: readonly string[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const t of tokens) map.set(t, (map.get(t) ?? 0) + 1);
  return map;
}

function buildSnippet(text: string, queryLower: string): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (compact.length <= SNIPPET_MAX_CHARS) return compact;
  const idx = compact.toLowerCase().indexOf(queryLower);
  if (idx < 0) return `${compact.slice(0, SNIPPET_MAX_CHARS - 3)}...`;
  const start = Math.max(0, idx - SNIPPET_LEAD_CHARS);
  const end = Math.min(compact.length, start + SNIPPET_MAX_CHARS);
  return `${start > 0 ? '...' : ''}${compact.slice(start, end)}${end < compact.length ? '...' : ''}`;
}

/** Local hybrid BM25 + exact-phrase search index across a client's accounting binder. */
export class ClientBinderIndex {
  private readonly chunks: IndexedChunk[] = [];
  private readonly docFreq = new Map<string, number>();
  private totalTokens = 0;

  /** Sanitizes, chunks, and indexes a document with SHA-256 provenance. */
  addDocument(doc: BinderDocumentInput): number {
    const sanitized = scanUntrustedText(doc.text).cleanText;
    const digest = doc.sha256 ?? toHex(sha256(new TextEncoder().encode(sanitized)));
    const parts = splitIntoChunks(sanitized, DEFAULT_CHUNK_CHARS);
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i] ?? '';
      const tokens = tokenizeBinderText(part);
      if (tokens.length === 0) continue;
      const tf = buildTermFreqs(tokens);
      for (const term of tf.keys()) {
        this.docFreq.set(term, (this.docFreq.get(term) ?? 0) + 1);
      }
      this.totalTokens += tokens.length;
      this.chunks.push({
        docId: doc.docId,
        sourceFile: doc.sourceFile,
        sha256: digest,
        pageOrSheet: doc.pageOrSheet,
        kind: doc.kind,
        chunkIndex: i,
        text: part,
        lowerText: part.toLowerCase(),
        termFreqs: tf,
        tokenCount: tokens.length,
      });
    }
    return parts.length;
  }

  /** Total indexed chunks currently held in memory. */
  get size(): number {
    return this.chunks.length;
  }

  private scoreChunk(chunk: IndexedChunk, queryTerms: readonly string[], queryLower: string): { score: number; matched: string[] } {
    const n = this.chunks.length;
    const avgLen = n > 0 ? this.totalTokens / n : 1;
    let bm25 = 0;
    const matched: string[] = [];
    for (const term of queryTerms) {
      const tf = chunk.termFreqs.get(term) ?? 0;
      if (tf === 0) continue;
      matched.push(term);
      const df = this.docFreq.get(term) ?? 0;
      const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
      const denom = tf + BM25_K1 * (1 - BM25_B + BM25_B * (chunk.tokenCount / avgLen));
      bm25 += idf * ((tf * (BM25_K1 + 1)) / denom);
    }
    if (matched.length === 0) return { score: 0, matched };
    const phraseBonus = queryLower.length >= 3 && chunk.lowerText.includes(queryLower) ? EXACT_PHRASE_BONUS : 0;
    const coverage = (matched.length / queryTerms.length) * COVERAGE_BONUS;
    return { score: Math.round((bm25 + phraseBonus + coverage) * 1000) / 1000, matched };
  }

  private toSearchHit(chunk: IndexedChunk, queryTerms: readonly string[], queryLower: string): BinderSearchHit | null {
    const { score, matched } = this.scoreChunk(chunk, queryTerms, queryLower);
    if (score <= 0) return null;
    return {
      docId: chunk.docId,
      sourceFile: chunk.sourceFile,
      sha256: chunk.sha256,
      pageOrSheet: chunk.pageOrSheet,
      kind: chunk.kind,
      chunkIndex: chunk.chunkIndex,
      snippet: buildSnippet(chunk.text, queryLower),
      score,
      matchedTerms: matched,
    };
  }

  /** Searches indexed chunks using hybrid BM25 + exact-phrase + token-coverage scoring. */
  search(query: string, limit: number = DEFAULT_LIMIT): readonly BinderSearchHit[] {
    const queryTerms = [...new Set(tokenizeBinderText(query.trim()))];
    if (queryTerms.length === 0 || this.chunks.length === 0) return [];
    const safeLimit = Number.isFinite(limit) && limit > 0 ? Math.min(Math.floor(limit), 100) : DEFAULT_LIMIT;
    const queryLower = query.trim().toLowerCase();
    const hits = this.chunks
      .map((c) => this.toSearchHit(c, queryTerms, queryLower))
      .filter((h): h is BinderSearchHit => h !== null);
    return hits
      .sort((a, b) => b.score - a.score || a.docId.localeCompare(b.docId) || a.chunkIndex - b.chunkIndex)
      .slice(0, safeLimit);
  }
}

/** Builds a searchable ClientBinderIndex from a live Books ledger plus optional extracted docs. */
export function buildBooksBinderIndex(
  books: Books,
  extraDocs: readonly BinderDocumentInput[] = [],
): ClientBinderIndex {
  const index = new ClientBinderIndex();
  for (const src of books.sources()) {
    index.addDocument({
      docId: `source:${src.displayNo}`,
      sourceFile: src.originalName,
      sha256: src.sha256,
      pageOrSheet: 'source-meta',
      kind: src.mediaType,
      text: `${src.displayNo} ${src.originalName} ${src.mediaType} ${src.provenance}`,
    });
  }
  for (const prop of books.proposals('all')) {
    const lines = prop.entry.lines.map((l) => `${l.account} ${l.memo ?? ''}`).join(' ');
    index.addDocument({
      docId: `proposal:${prop.id}`,
      sourceFile: 'ledger',
      pageOrSheet: prop.entry.date,
      kind: 'journal-proposal',
      text: `${prop.entry.date} ${prop.entry.memo} ${lines}`,
    });
  }
  for (const doc of extraDocs) index.addDocument(doc);
  return index;
}
