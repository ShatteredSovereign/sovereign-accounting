/**
 * Backup-Compatible Storage & Atomic Snapshots (src/backup).
 */
export { assertWithinDir, escapeSqlPathLiteral, readRegularFileSync, writeAtomicFile } from './fs-safe.ts';
export {
  createAtomicSnapshot,
  ensureDataLayout,
  listSnapshots,
  loadSnapshotManifest,
  restoreSnapshot,
  verifySnapshot,
} from './snapshots.ts';
export {
  SNAPSHOT_MANIFEST_VERSION,
  type CreateSnapshotOptions,
  type DataLayoutSummary,
  type RestoreSnapshotOptions,
  type RestoreSnapshotResult,
  type SnapshotManifest,
  type SnapshotRecord,
  type SnapshotTrigger,
  type SnapshotVerifyResult,
} from './types.ts';
