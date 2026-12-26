/**
 * Public entrypoint for `sovereign-accounting/kg` (ADR 0016 Per-Client Knowledge Graph).
 */
export { KgAuthoredStore } from './authored.ts';
export { FirmKnowledgeStore, type ProposeFirmPromotionInput } from './firm-layer.ts';
export { KgIndexStore } from './index-store.ts';
export { sanitizeKgText, validateFirmPromotionText, type KgSanitizeResult } from './sanitize.ts';
export {
  KG_EDGE_TYPES,
  KG_GENESIS_HASH,
  KG_NODE_TYPES,
  type AppendKgEdgeInput,
  type AppendKgNodeInput,
  type FirmPromotionProposal,
  type FirmPromotionStatus,
  type FirmPromotionValidation,
  type KgAuthoredEntry,
  type KgChainVerification,
  type KgEdgeRecord,
  type KgEdgeType,
  type KgEntryBase,
  type KgNeighbor,
  type KgNeighborsOptions,
  type KgNeighborsResult,
  type KgNodeRecord,
  type KgNodeType,
  type KgRebuildSummary,
  type KgSearchHit,
  type KgSearchOptions,
} from './types.ts';
export {
  ClientKnowledgeGraph,
  kgPathsForBooks,
  type ClientKgPaths,
} from './workspace.ts';
