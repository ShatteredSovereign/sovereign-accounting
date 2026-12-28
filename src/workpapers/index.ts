/**
 * Single-File Workpaper Revisioning & Owner-Only Recovery (src/workpapers).
 */
export {
  assertNoSymlinkAncestors,
  assertValidWorkpaperSize,
  resolveSafeWorkpaperPath,
  validateClientUuid,
  validateWorkpaperRelPath,
} from './path-guard.ts';
export {
  getWorkpaperHistory,
  listOwnerTrash,
  listWorkpapers,
  restoreWorkpaperFile,
  softDeleteWorkpaperFile,
  writeWorkpaperFile,
} from './store.ts';
export {
  DEFAULT_MAX_WORKPAPER_BYTES,
  WORKPAPER_INDEX_VERSION,
  type RestoreWorkpaperInput,
  type RestoreWorkpaperResult,
  type SoftDeleteWorkpaperInput,
  type TrashEntry,
  type WorkpaperIndex,
  type WorkpaperRecord,
  type WorkpaperRestoreMode,
  type WorkpaperRevision,
  type WorkpaperRole,
  type WriteWorkpaperInput,
} from './types.ts';
export { runForensicScan, type ForensicScanReport } from './forensic-scan.ts';
export { stageForensicAjeProposals } from './forensic-aje.ts';
