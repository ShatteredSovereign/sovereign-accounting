/**
 * Unified Suite Shell & Module Contract (sovereign.module.v1) barrel export.
 */
export { assertInsideRoot, ensureSafeDir, readBoundedUtf8, readJsonFileOrNull, writeJsonAtomic, writeTextAtomic } from './fs-atomic.ts';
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
