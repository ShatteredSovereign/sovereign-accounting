/**
 * Types for Flexible Firm Client Numbering & Date-Bounded Relationship Graph (src/client-graph).
 */

/** Schema version for the client numbering and relationship graph store. */
export const CLIENT_GRAPH_VERSION = 'sovereign.client-graph.v1' as const;

/** Entity classification for individuals and multi-tiered businesses. */
export type ClientEntityKind =
  | 'individual'
  | 'corporation'
  | 's_corp'
  | 'partnership'
  | 'llc'
  | 'trust'
  | 'nonprofit';

/** Supported legacy/external software systems for client ID aliases. */
export type ExternalAliasSystem = 'prosystem' | 'ultratax' | 'drake' | 'quickbooks' | 'other';

/** External software client ID alias (when tax software ID differs from folder/firm number). */
export interface ExternalClientAlias {
  readonly system: ExternalAliasSystem;
  readonly externalId: string;
  readonly label?: string;
}

/** Immutable-UUID client record with flexible firm numbering and external software aliases. */
export interface ClientRecord {
  readonly uuid: string;
  readonly clientNumber: string;
  readonly displayName: string;
  readonly entityKind: ClientEntityKind;
  readonly externalAliases: readonly ExternalClientAlias[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Supported relationship kinds for households and multi-tiered business structures. */
export type RelationshipKind =
  | 'parent_of'
  | 'dependent_of'
  | 'parent_company'
  | 'subsidiary'
  | 'partner_owner';

/** Date-bounded relationship link between two client UUIDs. */
export interface RelationshipLink {
  readonly id: string;
  readonly fromClientUuid: string;
  readonly toClientUuid: string;
  readonly kind: RelationshipKind;
  readonly effectiveFromYear: number;
  readonly effectiveToYear: number | null;
  readonly ownershipPct: number | null;
  readonly notes?: string;
  readonly createdAt: string;
}

/** Persisted client graph state at <dataDir>/clients/client-graph.json. */
export interface ClientGraphState {
  readonly schemaVersion: typeof CLIENT_GRAPH_VERSION;
  readonly updatedAt: string;
  readonly clients: readonly ClientRecord[];
  readonly links: readonly RelationshipLink[];
}

/** Input for registering a new client with an immutable internal UUID. */
export interface RegisterClientInput {
  readonly clientNumber: string;
  readonly displayName: string;
  readonly entityKind: ClientEntityKind;
  readonly externalAliases?: readonly ExternalClientAlias[];
  readonly now?: string;
}

/** Input for creating a date-bounded relationship link. */
export interface AddRelationshipInput {
  readonly fromClientUuid: string;
  readonly toClientUuid: string;
  readonly kind: RelationshipKind;
  readonly effectiveFromYear: number;
  readonly effectiveToYear?: number | null;
  readonly ownershipPct?: number | null;
  readonly notes?: string;
  readonly now?: string;
}

/** Household composition for a given tax year (parents + active dependents). */
export interface HouseholdTaxYearView {
  readonly parent: ClientRecord;
  readonly taxYear: number;
  readonly dependents: readonly ClientRecord[];
  readonly links: readonly RelationshipLink[];
}

/** Directed ownership / K-1 flow-through edge active in a given tax year. */
export interface OwnershipFlowEdge {
  readonly linkId: string;
  readonly ownerUuid: string;
  readonly entityUuid: string;
  readonly kind: 'parent_company' | 'subsidiary' | 'partner_owner';
  readonly ownershipPct: number;
  readonly effectiveOwnershipPct: number;
  readonly depth: number;
}

/** Consolidated business & K-1 hierarchy view for a given tax year. */
export interface ConsolidatedGroupView {
  readonly root: ClientRecord;
  readonly taxYear: number;
  readonly entities: readonly ClientRecord[];
  readonly edges: readonly OwnershipFlowEdge[];
  readonly effectiveOwnershipByUuid: Readonly<Record<string, number>>;
}

/** One unambiguous folder match produced by matchArchiveFolders(). */
export interface MatchedArchiveFolder {
  readonly folderName: string;
  readonly clientUuid: string;
  readonly clientNumber: string;
  readonly displayName: string;
  readonly matchedOn: 'clientNumber' | 'externalAlias' | 'customPattern';
  readonly matchedToken: string;
}

/** One ambiguous folder that matched multiple clients and requires manual confirmation. */
export interface AmbiguousArchiveFolder {
  readonly folderName: string;
  readonly candidateUuids: readonly string[];
  readonly candidateNumbers: readonly string[];
  readonly reason: string;
}

/** Preview result of matching messy legacy archive folders to registered clients. */
export interface ArchiveFolderMatchPreview {
  readonly matched: readonly MatchedArchiveFolder[];
  readonly ambiguous: readonly AmbiguousArchiveFolder[];
  readonly unmatched: readonly string[];
}
