/**
 * High-level per-client Knowledge Graph facade uniting kg-authored, disposable kg-index,
 * Books ledger mirroring, and durable binder document persistence (ADR 0016).
 */
import { basename, dirname, resolve } from 'node:path';
import type { Books } from '../core/books.ts';
import type { BinderDocumentInput } from '../suite/binder-rag.ts';
import { KgAuthoredStore } from './authored.ts';
import { KgIndexStore } from './index-store.ts';
import type {
  AppendKgEdgeInput,
  AppendKgNodeInput,
  KgChainVerification,
  KgEdgeRecord,
  KgNeighborsOptions,
  KgNeighborsResult,
  KgNodeRecord,
  KgRebuildSummary,
  KgSearchHit,
  KgSearchOptions,
} from './types.ts';

/** Companion file paths and derived clientId for a books.sqlite engagement. */
export interface ClientKgPaths {
  readonly authoredPath: string;
  readonly indexPath: string;
  readonly clientId: string;
}

/** Derives companion kg-authored and kg-index paths beside a books.sqlite file. */
export function kgPathsForBooks(booksPath: string, explicitClientId?: string): ClientKgPaths {
  const abs = resolve(booksPath);
  const folder = basename(dirname(abs)).trim();
  const base = basename(abs, '.sqlite').trim();
  const derived = folder !== '' && folder !== '.' ? folder : base || 'default-client';
  const clientId = explicitClientId !== undefined && explicitClientId.trim() !== '' ? explicitClientId.trim() : derived;
  return {
    authoredPath: `${abs}.kg-authored.sqlite`,
    indexPath: `${abs}.kg-index.sqlite`,
    clientId,
  };
}

/** Cohesive per-client Knowledge Graph facade (authored chain + rebuildable index). */
export class ClientKnowledgeGraph {
  readonly clientId: string;
  readonly authored: KgAuthoredStore;
  readonly index: KgIndexStore;

  private constructor(clientId: string, authored: KgAuthoredStore, index: KgIndexStore) {
    this.clientId = clientId;
    this.authored = authored;
    this.index = index;
  }

  /** Opens a client engagement's kg-authored and kg-index companion stores. */
  static open(booksPath: string, explicitClientId?: string): ClientKnowledgeGraph {
    const paths = kgPathsForBooks(booksPath, explicitClientId);
    const authored = KgAuthoredStore.open(paths.authoredPath, paths.clientId);
    const index = KgIndexStore.open(paths.indexPath, paths.clientId);
    if (index.isStale(authored)) {
      index.rebuildFromAuthored(authored);
    }
    return new ClientKnowledgeGraph(paths.clientId, authored, index);
  }

  /** Closes both underlying SQLite stores. */
  close(): void {
    this.index.close();
    this.authored.close();
  }

  /** Appends a node to kg-authored and updates the derived kg-index. */
  recordNode(input: Omit<AppendKgNodeInput, 'clientId'>): KgNodeRecord {
    const node = this.authored.appendNode({ ...input, clientId: this.clientId });
    this.index.rebuildFromAuthored(this.authored);
    return node;
  }

  /** Appends a directed edge to kg-authored and updates the derived kg-index. */
  recordEdge(input: Omit<AppendKgEdgeInput, 'clientId'>): KgEdgeRecord {
    const edge = this.authored.appendEdge({ ...input, clientId: this.clientId });
    this.index.rebuildFromAuthored(this.authored);
    return edge;
  }

  /** Durably records a universally ingested binder document in kg-authored (idempotent by docId). */
  recordBinderDocument(doc: BinderDocumentInput, actor = 'intake'): KgNodeRecord {
    const existing = this.authored.getNode(doc.docId);
    if (existing !== null) return existing;
    return this.recordNode({
      id: doc.docId,
      actor,
      nodeType: 'document',
      title: doc.sourceFile,
      body: doc.text,
      ...(doc.sha256 !== undefined ? { sourceSha256: doc.sha256 } : {}),
      ref: doc.docId,
      metadata: {
        sourceFile: doc.sourceFile,
        pageOrSheet: doc.pageOrSheet,
        kind: doc.kind,
      },
    });
  }

  /** Hydrates all durable binder documents stored in kg-authored for session restoration. */
  loadBinderDocuments(): BinderDocumentInput[] {
    const docs: BinderDocumentInput[] = [];
    for (const node of this.authored.listNodes()) {
      if (node.nodeType !== 'document') continue;
      const meta = node.metadata;
      if (meta === undefined || typeof meta['sourceFile'] !== 'string') continue;
      docs.push({
        docId: node.id,
        sourceFile: meta['sourceFile'],
        sha256: node.sourceSha256,
        pageOrSheet: meta['pageOrSheet'] ?? 'document',
        kind: meta['kind'] ?? 'document',
        text: node.body,
      });
    }
    return docs;
  }

  /** Idempotently mirrors Books accounts, sources, entries, and citations into kg-authored. */
  syncFromBooks(books: Books, actor = 'ledger-sync'): number {
    let added = 0;
    added += this.syncAccounts(books, actor);
    added += this.syncSources(books, actor);
    added += this.syncEntries(books, actor);
    if (added > 0 || this.index.isStale(this.authored)) {
      this.index.rebuildFromAuthored(this.authored);
    }
    return added;
  }

  /** Searches indexed nodes for this client engagement. */
  search(query: string, opts?: KgSearchOptions): readonly KgSearchHit[] {
    return this.index.search(query, { ...opts, clientId: opts?.clientId ?? this.clientId });
  }

  /** Deterministic bounded 2-hop traversal around a node ID. */
  getNeighbors(nodeId: string, opts?: KgNeighborsOptions): KgNeighborsResult {
    return this.index.getNeighbors(nodeId, opts);
  }

  /** Verifies the kg-authored SHA-256 hash chain. */
  verify(): KgChainVerification {
    return this.authored.verifyChain();
  }

  /** Rebuilds the disposable kg-index from kg-authored alone. */
  rebuildIndex(): KgRebuildSummary {
    return this.index.rebuildFromAuthored(this.authored);
  }

  private syncAccounts(books: Books, actor: string): number {
    let added = 0;
    for (const acct of books.accounts()) {
      const id = `acct:${acct.number}`;
      if (this.authored.getNode(id) !== null) continue;
      this.authored.appendNode({
        id,
        clientId: this.clientId,
        actor,
        nodeType: 'account',
        title: `${acct.number} ${acct.name}`,
        body: `Account ${acct.number} (${acct.name}), class ${acct.class}, normal ${acct.normal}`,
        ref: id,
      });
      added++;
    }
    return added;
  }

  private syncSources(books: Books, actor: string): number {
    let added = 0;
    for (const src of books.sources()) {
      const id = `src:${src.displayNo}`;
      if (this.authored.getNode(id) !== null) continue;
      this.authored.appendNode({
        id,
        clientId: this.clientId,
        actor,
        nodeType: 'document',
        title: src.originalName,
        body: `Source ${src.displayNo}: ${src.originalName} (${src.mediaType}, provenance ${src.provenance})`,
        sourceSha256: src.sha256,
        ref: id,
      });
      added++;
    }
    return added;
  }

  private syncEntries(books: Books, actor: string): number {
    let added = 0;
    for (const prop of books.proposals('all')) {
      const id = prop.postedAs !== null ? `je:${prop.postedAs}` : `proposal:${prop.id}`;
      if (this.authored.getNode(id) !== null) continue;
      this.authored.appendNode({
        id,
        clientId: this.clientId,
        actor,
        nodeType: 'transaction',
        title: `${id}: ${prop.entry.memo}`,
        body: `${prop.entry.date}: ${prop.entry.memo}`,
        ref: id,
      });
      added++;
      added += this.syncEntryEdges(id, prop.entry.cites, actor);
    }
    return added;
  }

  private syncEntryEdges(
    entryNodeId: string,
    cites: readonly { readonly source: string; readonly quote?: string | null }[],
    actor: string,
  ): number {
    let added = 0;
    for (const cite of cites) {
      const srcId = `src:${cite.source}`;
      if (this.authored.getNode(srcId) === null) continue;
      this.authored.appendEdge({
        clientId: this.clientId,
        actor,
        edgeType: 'cites',
        fromId: entryNodeId,
        toId: srcId,
        rationale: cite.quote ?? `Cites ${cite.source}`,
      });
      added++;
    }
    return added;
  }
}

