/**
 * Flexible Firm Client Numbering & Date-Bounded Relationship Graph (src/client-graph).
 */
export { matchArchiveFolders, type ArchiveFolderMatchOptions } from './folder-matcher.ts';
export { getConsolidatedGroupForTaxYear, getHouseholdForTaxYear, isStandaloneTaxpayer } from './queries.ts';
export { addRelationshipLink, endDateRelationship } from './relationships.ts';
export {
  addExternalAlias,
  findClientByAlias,
  findClientByNumber,
  listClients,
  loadClientGraph,
  normalizeClientNumber,
  registerClient,
  saveClientGraph,
  updateClientNumber,
} from './store.ts';
export {
  CLIENT_GRAPH_VERSION,
  type AddRelationshipInput,
  type AmbiguousArchiveFolder,
  type ArchiveFolderMatchPreview,
  type ClientEntityKind,
  type ClientGraphState,
  type ClientRecord,
  type ConsolidatedGroupView,
  type ExternalAliasSystem,
  type ExternalClientAlias,
  type HouseholdTaxYearView,
  type MatchedArchiveFolder,
  type OwnershipFlowEdge,
  type RegisterClientInput,
  type RelationshipKind,
  type RelationshipLink,
} from './types.ts';
