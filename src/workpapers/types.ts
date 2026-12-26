/**
 * Types for Single-File Workpaper Revisioning & Owner-Only Recovery (src/workpapers).
 */

/** Schema version for per-client workpaper revision manifests. */
export const WORKPAPER_INDEX_VERSION = 'sovereign.workpaper-index.v1' as const;

/** Default maximum size for a single workpaper file (25 MiB). */
export const DEFAULT_MAX_WORKPAPER_BYTES = 25 * 1024 * 1024;

/** Firm role used to enforce owner-only Trash restore and purge gates. */
export type WorkpaperRole = 'owner' | 'manager' | 'preparer' | 'staff' | 'viewer';

/** One immutable content-addressed revision of a workpaper file. */
export interface WorkpaperRevision {
  readonly version: number;
  readonly sha256: string;
  readonly bytes: number;
  readonly blobName: string;
  readonly actor: string;
  readonly timestamp: string;
  readonly note?: string;
}

/** Tracked workpaper record with full revision history and soft-delete state. */
export interface WorkpaperRecord {
  readonly relativePath: string;
  readonly currentVersion: number;
  readonly currentSha256: string;
  readonly bytes: number;
  readonly updatedAt: string;
  readonly updatedBy: string;
  readonly deleted: boolean;
  readonly deletedAt: string | null;
  readonly deletedBy: string | null;
  readonly trashFileName: string | null;
  readonly revisions: readonly WorkpaperRevision[];
}

/** Per-client workpaper index persisted atomically at clients/<uuid>/workpaper-index.json. */
export interface WorkpaperIndex {
  readonly schemaVersion: typeof WORKPAPER_INDEX_VERSION;
  readonly clientUuid: string;
  readonly updatedAt: string;
  readonly files: Readonly<Record<string, WorkpaperRecord>>;
}

/** Input for writing or updating a client workpaper file. */
export interface WriteWorkpaperInput {
  readonly dataDir: string;
  readonly clientUuid: string;
  readonly relativePath: string;
  readonly content: Buffer | string;
  readonly actor: string;
  readonly note?: string;
  readonly maxBytes?: number;
  readonly now?: string;
}

/** Input for soft-deleting a live workpaper into the owner-only Trash bin. */
export interface SoftDeleteWorkpaperInput {
  readonly dataDir: string;
  readonly clientUuid: string;
  readonly relativePath: string;
  readonly actor: string;
  readonly now?: string;
}

/** Restore mode for owner single-file recovery. */
export type WorkpaperRestoreMode = 'in-place' | 'side-by-side';

/** Input for restoring a single workpaper revision (from history or owner Trash). */
export interface RestoreWorkpaperInput {
  readonly dataDir: string;
  readonly clientUuid: string;
  readonly relativePath: string;
  readonly actor: string;
  readonly actorRole: WorkpaperRole;
  readonly version?: number;
  readonly mode?: WorkpaperRestoreMode;
  readonly now?: string;
}

/** Result returned by restoreWorkpaperFile(). */
export interface RestoreWorkpaperResult {
  readonly clientUuid: string;
  readonly sourceRelativePath: string;
  readonly restoredRelativePath: string;
  readonly restoredAbsolutePath: string;
  readonly restoredFromVersion: number;
  readonly newVersion: number;
  readonly sha256: string;
  readonly mode: WorkpaperRestoreMode;
}

/** Summary of a soft-deleted file waiting in the owner-only recovery bin. */
export interface TrashEntry {
  readonly relativePath: string;
  readonly trashFileName: string;
  readonly deletedAt: string;
  readonly deletedBy: string;
  readonly latestVersion: number;
  readonly sha256: string;
  readonly bytes: number;
}
