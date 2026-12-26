/**
 * Per-Client Knowledge Graph (ADR 0016) shared types and strict enum sets.
 * Zero runtime dependencies; per-client isolation is enforced on every record and query.
 */

/** Allowed node types in a per-client or firm Knowledge Graph. */
export type KgNodeType =
  | 'document'
  | 'workpaper'
  | 'transaction'
  | 'account'
  | 'entity'
  | 'policy'
  | 'finding'
  | 'organizer_item'
  | 'decision';

/** Allowed directed edge types connecting nodes within one Knowledge Graph. */
export type KgEdgeType =
  | 'cites'
  | 'supports'
  | 'reconciles'
  | 'contradicts'
  | 'rolls_forward_from'
  | 'belongs_to'
  | 'supersedes'
  | 'promoted_from';

/** Runtime validation set for KgNodeType (FM-026 safe lookup). */
export const KG_NODE_TYPES: ReadonlySet<string> = new Set<KgNodeType>([
  'document',
  'workpaper',
  'transaction',
  'account',
  'entity',
  'policy',
  'finding',
  'organizer_item',
  'decision',
]);

/** Runtime validation set for KgEdgeType (FM-026 safe lookup). */
export const KG_EDGE_TYPES: ReadonlySet<string> = new Set<KgEdgeType>([
  'cites',
  'supports',
  'reconciles',
  'contradicts',
  'rolls_forward_from',
  'belongs_to',
  'supersedes',
  'promoted_from',
]);

/** SHA-256 hex genesis prevHash for sequence 1 in kg-authored. */
export const KG_GENESIS_HASH = '0'.repeat(64);

/** Common hash-chained fields present on every kg-authored entry. */
export interface KgEntryBase {
  readonly id: string;
  readonly seq: number;
  readonly prevHash: string;
  readonly hash: string;
  readonly timestamp: string;
  readonly actor: string;
  readonly clientId: string;
  readonly sourceSha256: string;
  readonly sanitized: true;
}

/** Authored node record persisted in append-only hash-chained kg-authored. */
export interface KgNodeRecord extends KgEntryBase {
  readonly kind: 'node';
  readonly nodeType: KgNodeType;
  readonly title: string;
  readonly body: string;
  readonly ref?: string;
  readonly metadata?: Readonly<Record<string, string>>;
}

/** Authored directed edge record persisted in append-only hash-chained kg-authored. */
export interface KgEdgeRecord extends KgEntryBase {
  readonly kind: 'edge';
  readonly edgeType: KgEdgeType;
  readonly fromId: string;
  readonly toId: string;
  readonly rationale: string;
}

/** Union of all hash-chained entries in kg-authored. */
export type KgAuthoredEntry = KgNodeRecord | KgEdgeRecord;

/** Input for appending a new node to kg-authored. */
export interface AppendKgNodeInput {
  readonly id?: string;
  readonly clientId: string;
  readonly actor: string;
  readonly nodeType: KgNodeType;
  readonly title: string;
  readonly body: string;
  readonly sourceSha256?: string;
  readonly ref?: string;
  readonly timestamp?: string;
  readonly metadata?: Readonly<Record<string, string>>;
}

/** Input for appending a directed edge to kg-authored. */
export interface AppendKgEdgeInput {
  readonly id?: string;
  readonly clientId: string;
  readonly actor: string;
  readonly edgeType: KgEdgeType;
  readonly fromId: string;
  readonly toId: string;
  readonly rationale: string;
  readonly sourceSha256?: string;
  readonly timestamp?: string;
}

/** Result of verifying a kg-authored hash chain. */
export interface KgChainVerification {
  readonly ok: boolean;
  readonly clientId: string;
  readonly count: number;
  readonly headSeq: number;
  readonly headHash: string;
  readonly errors: readonly string[];
}

/** Ranked full-text search hit returned from kg-index. */
export interface KgSearchHit {
  readonly nodeId: string;
  readonly clientId: string;
  readonly nodeType: KgNodeType;
  readonly title: string;
  readonly snippet: string;
  readonly score: number;
  readonly sourceSha256: string;
  readonly ref?: string;
  readonly sanitized: true;
}

/** Search options for kg-index full-text retrieval. */
export interface KgSearchOptions {
  readonly clientId?: string;
  readonly limit?: number;
  readonly nodeTypes?: readonly KgNodeType[];
}

/** Neighbor discovered during deterministic bounded BFS traversal. */
export interface KgNeighbor {
  readonly nodeId: string;
  readonly nodeType: KgNodeType;
  readonly title: string;
  readonly hop: number;
  readonly viaEdgeType: KgEdgeType;
  readonly direction: 'out' | 'in';
  readonly fromId: string;
  readonly toId: string;
  readonly sourceSha256: string;
}

/** Result of deterministic 2-hop graph traversal. */
export interface KgNeighborsResult {
  readonly rootId: string;
  readonly clientId: string;
  readonly maxHops: number;
  readonly neighbors: readonly KgNeighbor[];
  readonly truncated: boolean;
  readonly totalVisited: number;
}

/** Options for deterministic bounded neighbor traversal. */
export interface KgNeighborsOptions {
  readonly maxHops?: number;
  readonly edgeTypes?: readonly KgEdgeType[];
  readonly limit?: number;
}

/** Rebuild summary for the disposable kg-index SQLite store. */
export interface KgRebuildSummary {
  readonly clientId: string;
  readonly nodeCount: number;
  readonly edgeCount: number;
  readonly headSeq: number;
  readonly headHash: string;
  readonly contentDigest: string;
}

/** Status of a human-reviewed firm-layer promotion proposal. */
export type FirmPromotionStatus = 'pending' | 'approved' | 'rejected';

/** Proposal to promote a de-identified client node into the shared firm-layer graph. */
export interface FirmPromotionProposal {
  readonly proposalId: string;
  readonly sourceClientHash: string;
  readonly sourceNodeId: string;
  readonly nodeType: KgNodeType;
  readonly title: string;
  readonly sanitizedBody: string;
  readonly rationale: string;
  readonly proposedBy: string;
  readonly proposedAt: string;
  readonly status: FirmPromotionStatus;
  readonly reviewer?: string;
  readonly decisionAt?: string;
  readonly decisionNotes?: string;
  readonly firmNodeId?: string;
}

/** Result of PII/client-identifying data validation before firm promotion. */
export interface FirmPromotionValidation {
  readonly ok: boolean;
  readonly reasons: readonly string[];
}
