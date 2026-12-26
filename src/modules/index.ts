/**
 * Unified Suite Shell & Module Contract (sovereign.module.v1) barrel export.
 */
export { assertInsideRoot, ensureSafeDir, readBoundedUtf8, readJsonFileOrNull, writeJsonAtomic, writeTextAtomic } from './fs-atomic.ts';
export {
  GL_BATCH_CONTRACT,
  GL_JOURNAL_CONTRACT,
  importGlBatch,
  parseGlBatchPayload,
  type GlBatchAccountDiagnostic,
  type GlBatchImportOptions,
  type GlBatchImportResult,
  type NormalizedGlBatch,
  type NormalizedGlEntry,
  type NormalizedGlLine,
} from './gl-batch-importer.ts';
export {
  BUILTIN_MODULES,
  SuiteContextBus,
  buildDefaultEnabledMap,
  getModuleManifest,
  isModuleId,
  listModulesWithState,
  loadModuleRegistryState,
  setModuleEnabled,
  validateTaxYear,
} from './registry.ts';
export {
  SOVEREIGN_MODULE_CONTRACT,
  type ContextSeatRole,
  type ModuleId,
  type ModuleManifest,
  type ModuleRegistryState,
  type SuiteContextListener,
  type SuiteContextPatch,
  type SuiteContextState,
} from './types.ts';

export {
  SIBLING_UI_CATALOG,
  getSiblingAppDescriptor,
  isSiblingAppSlug,
  listSiblingHubEntries,
  loadSiblingEndpoints,
  probeSiblingEndpoint,
  removeSiblingEndpoint,
  saveSiblingEndpoint,
  validateLoopbackEndpointUrl,
  type SiblingAppDescriptor,
  type SiblingAppSlug,
  type SiblingEndpointRecord,
  type SiblingEndpointStoreState,
  type SiblingHubEntry,
  type SiblingProbeResult,
} from './sibling-hub.ts';
export {
  parseHubProxyPath,
  proxySiblingHttpRequest,
  renderSiblingOfflinePage,
  rewriteSiblingHtml,
  type SiblingProxyOptions,
  type SiblingProxyRoute,
} from './sibling-proxy.ts';
